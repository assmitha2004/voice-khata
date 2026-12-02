import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, type DB } from '../src/db.ts';
import {
  createShop, addCustomer, recordEntry, reverseEntry, getBalancePaise, getStatementByToken,
  listCustomers, findCustomerByName, updateCustomer, LedgerError, type Shop, type Customer,
} from '../src/ledger.ts';

let db: DB, shop: Shop, ravi: Customer;
const key = (s: string) => `test-key-${s}`;

beforeEach(() => {
  db = openDb(':memory:');
  shop = createShop(db, { name: 'Murugan Stores', upiVpa: 'murugan@okaxis' });
  ravi = addCustomer(db, shop.id, { name: 'Ravi Anna', phone: '9876543210' });
});

const credit = (amountPaise: number, k: string, note: string | null = null) =>
  recordEntry(db, { shopId: shop.id, customerId: ravi.id, kind: 'credit', amountPaise, note, source: 'voice', idempotencyKey: key(k) });

test('credit and payment move the balance', () => {
  credit(25000, 'a', 'arisi');
  recordEntry(db, { shopId: shop.id, customerId: ravi.id, kind: 'payment', amountPaise: 10050, source: 'manual', idempotencyKey: key('b') });
  assert.equal(getBalancePaise(db, ravi.id), 14950);
});

test('double-save with the same key is blocked and returns the original', () => {
  const first = credit(25000, 'tap1', 'arisi');
  const retry = credit(25000, 'tap1', 'arisi');
  assert.equal(first.duplicate, false);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.entry.id, first.entry.id);
  assert.equal(getBalancePaise(db, ravi.id), 25000);
});

test('reusing a key for a different entry is a conflict, never an overwrite', () => {
  credit(25000, 'tap1');
  assert.throws(() => credit(30000, 'tap1'), (e: any) => e instanceof LedgerError && e.code === 'IDEMPOTENCY_CONFLICT');
  assert.equal(getBalancePaise(db, ravi.id), 25000);
});

test('entries are append-only at the database level', () => {
  const { entry } = credit(25000, 'a');
  assert.throws(() => db.prepare('UPDATE entries SET amount_paise = 1 WHERE id = ?').run(entry.id), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM entries WHERE id = ?').run(entry.id), /append-only/);
});

test('database rejects non-integer, zero and negative amounts even if app code is bypassed', () => {
  const ins = db.prepare(`INSERT INTO entries (shop_id, customer_id, kind, amount_paise, source, idempotency_key) VALUES (?, ?, 'credit', ?, 'manual', ?)`);
  assert.throws(() => ins.run(shop.id, ravi.id, 250.5, key('f')));
  assert.throws(() => ins.run(shop.id, ravi.id, 0, key('z')));
  assert.throws(() => ins.run(shop.id, ravi.id, -100, key('n')));
});

test('app code rejects float paise before touching the DB', () => {
  assert.throws(() => credit(250.5, 'x'), /integer/);
});

test('reversal cancels an entry but keeps it in history', () => {
  const { entry } = credit(25000, 'a', 'arisi');
  credit(4000, 'b', 'paal');
  reverseEntry(db, { shopId: shop.id, entryId: entry.id, idempotencyKey: key('rev'), note: 'wrong customer' });
  assert.equal(getBalancePaise(db, ravi.id), 4000);
  const st = getStatementByToken(db, ravi.share_token)!;
  assert.equal(st.entries.length, 3);
  assert.equal(st.entries.find((e) => e.id === entry.id)!.reversed, true);
});

test('an entry can be reversed only once; reversals cannot be reversed', () => {
  const { entry } = credit(25000, 'a');
  const rev = reverseEntry(db, { shopId: shop.id, entryId: entry.id, idempotencyKey: key('r1') });
  // same tap retried -> idempotent
  assert.equal(reverseEntry(db, { shopId: shop.id, entryId: entry.id, idempotencyKey: key('r1') }).duplicate, true);
  assert.throws(() => reverseEntry(db, { shopId: shop.id, entryId: entry.id, idempotencyKey: key('r2') }),
    (e: any) => e.code === 'ALREADY_REVERSED');
  assert.throws(() => reverseEntry(db, { shopId: shop.id, entryId: rev.entry.id, idempotencyKey: key('r3') }),
    (e: any) => e.code === 'INVALID_INPUT');
  assert.equal(getBalancePaise(db, ravi.id), 0);
});

test('reversing a payment adds the amount back', () => {
  credit(10000, 'a');
  const pay = recordEntry(db, { shopId: shop.id, customerId: ravi.id, kind: 'payment', amountPaise: 10000, source: 'manual', idempotencyKey: key('p') });
  reverseEntry(db, { shopId: shop.id, entryId: pay.entry.id, idempotencyKey: key('r') });
  assert.equal(getBalancePaise(db, ravi.id), 10000);
});

test('one shop cannot write to or reverse another shop\'s customers', () => {
  const other = createShop(db, { name: 'Tea Stall' });
  assert.throws(() => recordEntry(db, { shopId: other.id, customerId: ravi.id, kind: 'credit', amountPaise: 100, source: 'manual', idempotencyKey: key('x') }),
    (e: any) => e.code === 'NOT_FOUND');
  const { entry } = credit(100, 'a');
  assert.throws(() => reverseEntry(db, { shopId: other.id, entryId: entry.id, idempotencyKey: key('y') }),
    (e: any) => e.code === 'NOT_FOUND');
  // even raw SQL is stopped by the trigger
  assert.throws(() => db.prepare(`INSERT INTO entries (shop_id, customer_id, kind, amount_paise, source, idempotency_key) VALUES (?, ?, 'credit', 100, 'manual', ?)`)
    .run(other.id, ravi.id, key('raw')), /does not belong/);
});

test('the mobile number tells customers apart: required, checked, unique per shop; names may repeat', () => {
  assert.equal(findCustomerByName(db, shop.id, '  ravi   ANNA ')?.id, ravi.id);
  assert.throws(() => addCustomer(db, shop.id, { name: 'Murugan' }), (e: any) => e.code === 'PHONE_REQUIRED');
  assert.throws(() => addCustomer(db, shop.id, { name: 'Murugan', phone: '12345' }), (e: any) => e.code === 'PHONE_INVALID');
  // Ravi's number again, under any name: refused, pointing at Ravi.
  assert.throws(() => addCustomer(db, shop.id, { name: 'Murugan', phone: '+91 98765 43210' }), (e: any) => e.code === 'PHONE_TAKEN' && e.customerIds[0] === ravi.id);
  // Another Ravi (even spelled the same, or in Tamil) with his own number is a different person.
  const other = addCustomer(db, shop.id, { name: 'ரவி அண்ணா', phone: '91234 56789' });
  assert.equal(other.phone, '9123456789');
  assert.equal(addCustomer(db, shop.id, { name: 'Ravi Anna', phone: '9000000001' }).name, 'Ravi Anna');
  assert.throws(() => updateCustomer(db, shop.id, other.id, { phone: '9876543210' }), (e: any) => e.code === 'PHONE_TAKEN');
  assert.equal(updateCustomer(db, shop.id, other.id, { phone: '9123400000' }).phone, '9123400000');
  // The same number may be used in another shop.
  const shop2 = createShop(db, { name: 'Other shop' });
  assert.equal(addCustomer(db, shop2.id, { name: 'Ravi', phone: '9876543210' }).phone, '9876543210');
});

test('statement: unknown token returns nothing; known token gives running balance newest-first', () => {
  assert.equal(getStatementByToken(db, 'nope'), undefined);
  credit(25000, 'a', 'arisi');
  credit(4000, 'b', 'paal');
  const st = getStatementByToken(db, ravi.share_token)!;
  assert.equal(st.shop.upi_vpa, 'murugan@okaxis');
  assert.equal(st.balance_paise, 29000);
  assert.deepEqual(st.entries.map((e) => e.running_balance_paise), [29000, 25000]);
});

test('share tokens are unique and long', () => {
  const b = addCustomer(db, shop.id, { name: 'Lakshmi', phone: '9000000002' });
  assert.notEqual(b.share_token, ravi.share_token);
  assert.ok(ravi.share_token.length >= 22);
});

test('listCustomers shows who owes most first', () => {
  const b = addCustomer(db, shop.id, { name: 'Lakshmi', phone: '9000000002' });
  credit(1000, 'a');
  recordEntry(db, { shopId: shop.id, customerId: b.id, kind: 'credit', amountPaise: 5000, source: 'voice', idempotencyKey: key('b') });
  assert.deepEqual(listCustomers(db, shop.id).map((c) => [c.name, c.balance_paise]), [['Lakshmi', 5000], ['Ravi Anna', 1000]]);
});

test('invalid UPI ID is rejected', () => {
  assert.throws(() => createShop(db, { name: 'X', upiVpa: 'not-a-vpa' }), (e: any) => e.code === 'INVALID_INPUT');
});
