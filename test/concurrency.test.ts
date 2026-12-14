// Durability under concurrent load: the guarantees the ledger claims, measured rather than asserted.
//
// A shopkeeper taps Confirm on a bad signal and the phone retries; two people work the same shop on
// two phones; a reversal is tapped twice. Each of these is a race, and each must leave the money
// exactly right. These tests fire real HTTP requests all at once and check the balance to the paise.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server/app.ts';

let app: Server, A = '', db: ReturnType<typeof openDb>;

before(async () => {
  db = openDb(':memory:');
  const handler = createApp({ db, log: () => {} });
  app = createServer((q, s) => void handler(q, s));
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  A = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
after(async () => { await new Promise<void>((r) => app.close(() => r())); db.close(); });

const req = async (tok: string | null, path: string, body?: unknown) => {
  const r = await fetch(A + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: await r.json() as any };
};

/** A fresh shop with one customer, so each test starts from a zero balance. */
async function shop() {
  const tok = (await req(null, '/api/shops', { name: 'Load Test Stores' })).body.token as string;
  const id = (await req(tok, '/api/customers', { name: 'Ravi anna', phone: `9${Date.now() % 1000000000}` })).body.customer.id as number;
  return { tok, id };
}
const uuid = () => crypto.randomUUID();
const balance = async (tok: string, id: number) => (await req(tok, `/api/customers/${id}`)).body.customer.balancePaise as number;
const entryCount = async (tok: string, id: number) => (await req(tok, `/api/customers/${id}`)).body.entries.length as number;

const entry = (customerId: number, amountPaise: number, key: string, kind: 'credit' | 'payment' = 'credit') =>
  ({ customerId, kind, amountPaise, source: 'manual' as const, idempotencyKey: key });

test('50 simultaneous retries of ONE confirm save exactly one entry', async () => {
  const { tok, id } = await shop();
  const key = uuid();

  // The same tap, re-sent 50 times at once: a flaky signal, or the shopkeeper tapping again.
  const results = await Promise.all(Array.from({ length: 50 }, () => req(tok, '/api/entries', entry(id, 25000, key))));

  assert.equal(results.filter((r) => r.status === 201 || r.status === 200).length, 50, 'every retry is answered, none errors');
  assert.equal(results.filter((r) => r.body.duplicate === false).length, 1, 'exactly one request actually saved the entry');
  assert.equal(results.filter((r) => r.body.duplicate === true).length, 49, 'the other 49 are told it was already saved');

  const ids = new Set(results.map((r) => r.body.entry.id));
  assert.equal(ids.size, 1, 'all 50 responses describe the same single entry');
  assert.equal(await entryCount(tok, id), 1);
  assert.equal(await balance(tok, id), 25000, 'the customer owes 250 rupees, not 50 x 250');
});

test('50 different entries sent at once all land, with no lost update', async () => {
  const { tok, id } = await shop();
  // 1 + 2 + ... + 50 rupees, each its own entry, all in flight together.
  const amounts = Array.from({ length: 50 }, (_, i) => (i + 1) * 100);
  const expected = amounts.reduce((a, b) => a + b, 0);

  const results = await Promise.all(amounts.map((paise) => req(tok, '/api/entries', entry(id, paise, uuid()))));

  assert.equal(results.filter((r) => r.status === 201).length, 50, 'all 50 were saved');
  assert.equal(new Set(results.map((r) => r.body.entry.id)).size, 50, 'each got its own row');
  assert.equal(await entryCount(tok, id), 50);
  // A lost update would show here: the balance is recomputed from the rows, not incremented in place.
  assert.equal(await balance(tok, id), expected, `balance is exactly ${expected} paise`);
});

test('credits and payments racing each other still settle to the exact paise', async () => {
  const { tok, id } = await shop();
  // 30 credits of 100 rupees and 30 payments of 40 rupees, interleaved: 3000 - 1200 = 1800 rupees.
  const calls = [
    ...Array.from({ length: 30 }, () => req(tok, '/api/entries', entry(id, 10000, uuid(), 'credit'))),
    ...Array.from({ length: 30 }, () => req(tok, '/api/entries', entry(id, 4000, uuid(), 'payment'))),
  ];
  const results = await Promise.all(calls);
  assert.equal(results.filter((r) => r.status === 201).length, 60);
  assert.equal(await balance(tok, id), 30 * 10000 - 30 * 4000);
});

test('an entry can be reversed only once, however many reversals race', async () => {
  const { tok, id } = await shop();
  const saved = await req(tok, '/api/entries', entry(id, 50000, uuid()));
  const entryId = saved.body.entry.id as number;
  assert.equal(await balance(tok, id), 50000);

  // Twenty reversals of the same entry, each with its own key, all at once.
  const results = await Promise.all(Array.from({ length: 20 }, () => req(tok, `/api/entries/${entryId}/reverse`, { idempotencyKey: uuid() })));

  const ok = results.filter((r) => r.status === 200 || r.status === 201);
  assert.equal(ok.length, 1, 'exactly one reversal is accepted (UNIQUE reverses_entry_id)');
  assert.equal(results.length - ok.length, 19, 'the other 19 are refused rather than silently applied');
  // Reversed to zero, not to minus nine lakh.
  assert.equal(await balance(tok, id), 0);
});

test('reusing an idempotency key for DIFFERENT money is refused, not silently accepted', async () => {
  const { tok, id } = await shop();
  const key = uuid();
  const first = await req(tok, '/api/entries', entry(id, 10000, key));
  assert.equal(first.status, 201);

  // Same key, different amount: this is a bug in the caller, and must never overwrite or double-save.
  const second = await req(tok, '/api/entries', entry(id, 99900, key));
  assert.ok(second.status >= 400, `expected a refusal, got ${second.status}`);
  assert.equal(await balance(tok, id), 10000, 'the original entry is untouched');
  assert.equal(await entryCount(tok, id), 1);
});

test('the ledger is append-only even against direct SQL: no UPDATE, no DELETE', async () => {
  const { tok, id } = await shop();
  await req(tok, '/api/entries', entry(id, 12345, uuid()));
  const row = db.prepare('SELECT id FROM entries WHERE customer_id = ?').get(id) as { id: number };

  // Application code is not the guard here — the database is. These must throw.
  assert.throws(() => db.prepare('UPDATE entries SET amount_paise = 1 WHERE id = ?').run(row.id), /append-only|no_update/i);
  assert.throws(() => db.prepare('DELETE FROM entries WHERE id = ?').run(row.id), /append-only|no_delete/i);
  assert.equal(await balance(tok, id), 12345, 'the money is unchanged after both attempts');
});

test('money is integer paise: the database itself rejects a fractional amount', async () => {
  const { tok, id } = await shop();
  // STRICT tables make this a storage error, not a rounding bug that shows up months later.
  assert.throws(() => db.prepare(
    "INSERT INTO entries (shop_id, customer_id, kind, amount_paise, source, idempotency_key) VALUES (1, ?, 'credit', 1.5, 'manual', ?)",
  ).run(id, uuid()));
  assert.equal(await balance(tok, id), 0);
});

test('one shop cannot read or write another shop\'s customers', async () => {
  const a = await shop();
  const b = await shop();
  // B's token against A's customer: both the read and the write must fail.
  assert.equal((await req(b.tok, `/api/customers/${a.id}`)).status, 404);
  const write = await req(b.tok, '/api/entries', entry(a.id, 5000, uuid()));
  assert.ok(write.status >= 400, `expected a refusal, got ${write.status}`);
  assert.equal(await balance(a.tok, a.id), 0, "A's balance is untouched");
});
