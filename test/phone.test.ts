// The mobile number tells customers apart: required, unique in a shop, never money. Goods match across languages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mobileNumber, findMobile, moneyScan, pickByPhone, showMobile } from '../src/parse/phone.ts';
import { matchCustomer } from '../src/parse/names.ts';
import { resolveCustomer, buildDraft } from '../src/parse/draft.ts';
import { sameItem } from '../src/parse/items.ts';
import { ruleExtract } from '../src/parse/rules.ts';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server/app.ts';
import type { ExtractedFields } from '../src/parse/fields.ts';

test('mobile numbers: saved as 10 digits, found inside speech, never money', () => {
  assert.equal(mobileNumber('98765 43210'), '9876543210');
  assert.equal(mobileNumber('+91 98765-43210'), '9876543210');
  assert.equal(mobileNumber('098765 43210'), '9876543210');
  assert.equal(mobileNumber('12345 67890'), null, 'Indian mobiles start with 6-9');
  assert.equal(mobileNumber('98765'), null);
  assert.equal(findMobile('Ravi phone 98765 43210')?.number, '9876543210');
  assert.equal(showMobile('9876543210'), '98765 43210');
  const s = moneyScan('Ravi 98765 43210 ku 200 arisi');
  assert.deepEqual(s.amounts.map((a) => a.paise), [20000], 'only 200 is money');
  const r = ruleExtract('Ravi anna 98765 43210 ku 200 arisi');
  assert.equal(r.customer_name, 'Ravi anna');
  assert.equal(r.amount_text, '200');
  assert.equal(r.item, 'arisi');
});

const ravis = [
  { id: 1, name: 'Ravi anna', phone: '9876543210' },
  { id: 2, name: 'ரவி அண்ணா', phone: '9123456789' },
  { id: 3, name: 'Lakshmi akka', phone: '9000000001' },
];

test('same name: the number decides; no number = ask; unknown number = maybe a new person', () => {
  const ask = matchCustomer('Ravi', ravis);
  assert.ok(ask.status === 'uncertain' && ask.reason === 'same_name' && ask.candidates.length === 2);
  const byNum = matchCustomer('Ravi', ravis, '9123456789');
  assert.ok(byNum.status === 'matched' && byNum.customer.id === 2);
  const newNum = matchCustomer('Ravi', ravis, '9999999999');
  assert.ok(newNum.status === 'uncertain' && newNum.reason === 'phone_differs');
  assert.equal(matchCustomer('Murugan', ravis, '9999999999').status, 'not_found');
  // Someone else's number with a different name: don't silently pick.
  const clash = matchCustomer('Murugan', ravis, '9000000001');
  assert.ok(clash.status === 'uncertain' && clash.candidates[0]!.id === 3);
  // Number alone settles it.
  const only = matchCustomer(null, ravis, '9000000001');
  assert.ok(only.status === 'matched' && only.customer.id === 3);
});

test('the AI picking one of two Ravis is not trusted: ask (we never silently pick who owes)', () => {
  const f: ExtractedFields = { intent: 'entry', customer_name: 'Ravi anna', customer_id: 1, candidate_ids: [], kind: 'credit', amount_text: '200', item: null, portion_text: null };
  const r = resolveCustomer(f, ravis);
  assert.ok(r.status === 'uncertain' && r.reason === 'same_name');
  const d = buildDraft({ transcript: 'Ravi anna 98765 43210 ku 200', fields: { ...f, customer_id: null }, customers: ravis, extractor: 'rules' });
  assert.equal(d.customer.match?.id, 1);
  assert.equal(d.customer.spokenPhone, '9876543210');
  assert.equal(d.amountPaise, 20000);
  assert.ok(!d.issues.includes('MULTIPLE_AMOUNTS'), 'the phone number is not a second amount');
  const two = buildDraft({ transcript: 'Ravi anna ku 200', fields: { ...f, customer_id: null }, customers: ravis, extractor: 'rules' });
  assert.ok(two.issues.includes('PHONE_NEEDED'));
});

test('"which Ravi?" answered with the number or its last 4 digits', () => {
  assert.deepEqual(pickByPhone('3210', ravis).map((c) => c.id), [1]);
  assert.deepEqual(pickByPhone('98765 43210', ravis).map((c) => c.id), [1]);
  assert.deepEqual(pickByPhone('கடைசி நம்பர் 6789', ravis).map((c) => c.id), [2]);
  assert.deepEqual(pickByPhone('12', ravis), [], 'too few digits');
  assert.deepEqual(pickByPhone('5555', ravis), []);
});

test('goods match across languages', () => {
  assert.ok(sameItem('milk', 'paal'));
  assert.ok(sameItem('பால்', 'paal'));
  assert.ok(sameItem('paalukku', 'பால்'));
  assert.ok(sameItem('rice', 'அரிசி'));
  assert.ok(!sameItem('milk', 'arisi'));
});

test('API: phone required and unique; same name allowed; "paid 50 for milk" goes against the milk', async () => {
  const handler = createApp({ db: openDb(':memory:'), log: () => {} });
  const srv = createServer((q, s) => void handler(q, s));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const A = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const call = async (tok: string | null, method: string, path: string, body?: unknown) => {
    const r = await fetch(A + path, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, json: (await r.json()) as any };
  };
  try {
    const tok = (await call(null, 'POST', '/api/shops', { name: 'S' })).json.token;
    let r = await call(tok, 'POST', '/api/customers', { name: 'Ravi anna' });
    assert.equal(r.json.error.code, 'PHONE_REQUIRED');
    r = await call(tok, 'POST', '/api/customers', { name: 'Ravi anna', phone: '12345' });
    assert.equal(r.json.error.code, 'PHONE_INVALID');
    r = await call(tok, 'POST', '/api/customers', { name: 'Ravi anna', address: '12, Gandhi street', phone: '9876543210' });
    assert.equal(r.status, 400, 'no address field any more');
    const c = (await call(tok, 'POST', '/api/customers', { name: 'Ravi anna', phone: '+91 98765 43210' })).json.customer;
    assert.equal(c.phone, '9876543210');
    assert.equal(c.address, undefined);
    // Same name, another number: a different person.
    const c2 = (await call(tok, 'POST', '/api/customers', { name: 'ரவி அண்ணா', phone: '91234 56789' })).json.customer;
    assert.ok(c2.id);
    // Same number again: refused, and says whose it is.
    r = await call(tok, 'POST', '/api/customers', { name: 'Murugan', phone: '098765 43210' });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'PHONE_TAKEN');
    assert.deepEqual(r.json.error.customerIds, [c.id]);
    r = await call(tok, 'PATCH', `/api/customers/${c2.id}`, { phone: '9876543210' });
    assert.equal(r.json.error.code, 'PHONE_TAKEN');
    r = await call(tok, 'PATCH', `/api/customers/${c2.id}`, { phone: '0 91234 00000' });
    assert.equal(r.json.customer.phone, '9123400000');
    // "Which Ravi?" by the last digits
    r = await call(tok, 'POST', '/api/customers/pick', { candidateIds: [c.id, c2.id], spoken: '3210' });
    assert.equal(r.json.status, 'matched');
    assert.equal(r.json.customer.id, c.id);

    await call(tok, 'POST', '/api/entries', { customerId: c.id, kind: 'credit', amountPaise: 30000, note: 'arisi', source: 'manual', idempotencyKey: 'phone-test-0001' });
    await call(tok, 'POST', '/api/entries', { customerId: c.id, kind: 'credit', amountPaise: 5000, note: 'paal', source: 'manual', idempotencyKey: 'phone-test-0002' });
    for (const t of ['Ravi anna 98765 43210 paal ku 50 kuduthaar', 'ரவி அண்ணா 9876543210 பால் 50 ரூபாய் கொடுத்தார்', 'Ravi anna 98765 43210 paid 50 for milk']) {
      const d = (await call(tok, 'POST', '/api/drafts', { transcript: t })).json.draft;
      assert.equal(d.customer.match?.id, c.id, t);
      assert.equal(d.kind, 'payment', t);
      assert.equal(d.amountPaise, 5000, t);
      assert.equal(d.appliesTo?.note, 'paal', t);
    }
    // No number: two Ravis, so it asks.
    const d = (await call(tok, 'POST', '/api/drafts', { transcript: 'Ravi anna ku 100' })).json.draft;
    assert.ok(d.issues.includes('PHONE_NEEDED'));
    assert.equal(d.candidates?.length ?? d.customer.candidates.length, 2);
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

test('migration v4: addresses removed, phones kept and made unique, a copy kept first', async () => {
  const { mkdtempSync, rmSync, existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { DatabaseSync } = await import('node:sqlite');
  const { MIGRATIONS_FOR_TEST, migrateTo } = await import('../src/db.ts');
  const dir = mkdtempSync(join(tmpdir(), 'vk-mig-'));
  try {
    const path = join(dir, 'k.db');
    const old = new DatabaseSync(path);
    old.exec('PRAGMA foreign_keys = ON');
    migrateTo(old, 3); // the notebook as it was, with addresses
    old.exec(`INSERT INTO shops (id, name) VALUES (1, 'S');
      INSERT INTO customers (shop_id, name, name_key, address, address_key, phone, share_token) VALUES
        (1, 'Ravi', 'ravi', '12, Gandhi street', '#12 kanti street', '9876543210', 'tok-aaaaaaaaaaaaaaaaaaaa1'),
        (1, 'Ravi', 'ravi', '14, Gandhi street', '#14 kanti street', '+91 98765 43210', 'tok-aaaaaaaaaaaaaaaaaaaa2'),
        (1, 'Mani', 'mani', '1, X st', '#1 x', NULL, 'tok-aaaaaaaaaaaaaaaaaaaa3');`);
    old.close();
    const db = openDb(path);
    assert.ok(existsSync(`${path}.before-v${MIGRATIONS_FOR_TEST}`), 'copy kept before migrating');
    const rows = db.prepare('SELECT name, phone FROM customers ORDER BY id').all() as any[];
    assert.deepEqual(rows.map((r) => [r.name, r.phone]), [['Ravi', '9876543210'], ['Ravi', null], ['Mani', null]],
      'the older customer keeps a shared number; the newer one must add theirs again');
    const cols = (db.prepare('PRAGMA table_info(customers)').all() as any[]).map((c) => c.name);
    assert.ok(!cols.includes('address') && !cols.includes('address_key'));
    assert.throws(() => db.prepare("UPDATE customers SET phone = '9876543210' WHERE name = 'Mani'").run(), /UNIQUE/);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
