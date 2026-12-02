// House number + street tell people apart; house numbers are never money; goods match across languages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { findHouseNumbers, moneyScan, splitAddress, addressProblems } from '../src/parse/address.ts';
import { compareAddresses } from '../src/parse/phonetic.ts';
import { matchCustomer } from '../src/parse/names.ts';
import { sameItem } from '../src/parse/items.ts';
import { ruleExtract } from '../src/parse/rules.ts';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server/app.ts';

test('house numbers in speech are found and kept out of the money', () => {
  const cases: Array<[string, string | null, number[]]> = [
    ['12 Gandhi street Ravi anna ku 200', '12', [20000]],
    ['Ravi anna number 12 Gandhi street 200 kuduthaar', '12', [20000]],
    ['door no 4/12A Gandhi street Ravi 50', '4/12A', [5000]],
    ['காந்தி தெரு 12-ல ரவி அண்ணா 300 கொடுத்தார்', '12', [30000]],
    ['12ஆம் நம்பர் வீடு ரவி 300', '12', [30000]],
    ['Ravi anna ku 200 arisi', null, [20000]],
    ['Ravi anna 5th cross 300', null, [30000]],     // "5th cross" is a street name, not a house or money
    ['Ravi anna 12 rupees Gandhi street', null, [1200]], // money said with "rupees" stays money
  ];
  for (const [t, house, money] of cases) {
    assert.equal(findHouseNumbers(t)[0]?.number ?? null, house, t);
    assert.deepEqual(moneyScan(t).amounts.map((a) => a.paise), money, t);
  }
});

test('offline rules: the house number goes into the address, the amount stays the amount', () => {
  const x = ruleExtract('12 Gandhi street Ravi anna ku 200 arisi');
  assert.deepEqual([x.customer_name, x.customer_address, x.amount_text, x.item], ['Ravi anna', '12, Gandhi street', '200', 'arisi']);
  const y = ruleExtract('Ravi anna number 7 Gandhi street 100 kuduthaar');
  assert.deepEqual([y.customer_name, y.customer_address, y.amount_text], ['Ravi anna', '7, Gandhi street', '100']);
});

test('saved addresses: split into house number and street; both required', () => {
  assert.deepEqual(splitAddress('12, Gandhi street'), { house: '12', street: 'Gandhi street' });
  assert.deepEqual(splitAddress('No 12 Gandhi st'), { house: '12', street: 'Gandhi st' });
  assert.deepEqual(splitAddress('Gandhi street 7'), { house: '7', street: 'Gandhi street' });
  assert.deepEqual(splitAddress('4/12A காந்தி தெரு'), { house: '4/12A', street: 'காந்தி தெரு' });
  assert.deepEqual(addressProblems('Gandhi street'), ['house']);
  assert.deepEqual(addressProblems('12'), ['street']);
  assert.deepEqual(addressProblems(null), ['house', 'street']);
  assert.deepEqual(addressProblems('12, Gandhi street'), []);
});

test('same street, different house = different people; house not said = ask', () => {
  assert.equal(compareAddresses('12, Gandhi street', '12 Gandhi st'), 'same');
  assert.equal(compareAddresses('12, Gandhi street', '12, காந்தி தெரு'), 'same');
  assert.equal(compareAddresses('12, Gandhi street', '14, Gandhi street'), 'different');
  assert.equal(compareAddresses('12, Gandhi street', '12, Nehru street'), 'different');
  assert.equal(compareAddresses('3, 5th cross', '3, 6th cross'), 'different');

  const ravis = [{ id: 1, name: 'Ravi anna', address: '12, Gandhi street' }, { id: 2, name: 'Ravi anna', address: '14, Gandhi street' }];
  const r12 = matchCustomer('Ravi anna', ravis, '12 Gandhi street');
  assert.ok(r12.status === 'matched' && r12.customer.id === 1);
  const r14 = matchCustomer('ரவி அண்ணா', ravis, 'காந்தி தெரு 14');
  assert.ok(r14.status === 'matched' && r14.customer.id === 2);
  const street = matchCustomer('Ravi anna', ravis, 'Gandhi street');
  assert.ok(street.status === 'uncertain' && street.candidates.length === 2, 'only the street said: ask which house');
});

test('goods match across languages', () => {
  assert.ok(sameItem('milk', 'paal'));
  assert.ok(sameItem('பால்', 'paal'));
  assert.ok(sameItem('paalukku', 'பால்'));
  assert.ok(sameItem('rice', 'அரிசி'));
  assert.ok(!sameItem('milk', 'arisi'));
});

test('API: customer needs house number + street; "paid 50 for milk" goes against the milk', async () => {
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
    let r = await call(tok, 'POST', '/api/customers', { name: 'Ravi anna', phone: '9876543210' });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'ADDRESS_INCOMPLETE');
    r = await call(tok, 'POST', '/api/customers', { name: 'Ravi anna', address: 'Gandhi street', phone: '9876543210' });
    assert.deepEqual(r.json.error.missing, ['house']);
    const c = (await call(tok, 'POST', '/api/customers', { name: 'Ravi anna', address: 'no 12 gandhi street', phone: '9876543210' })).json.customer;
    assert.equal(c.address, '12, gandhi street');
    // Same name, same street, another house: a different person.
    assert.equal((await call(tok, 'POST', '/api/customers', { name: 'Ravi anna', address: '14, Gandhi street', phone: '9876543210' })).status, 201);
    // Same name, same house: refused.
    assert.equal((await call(tok, 'POST', '/api/customers', { name: 'ரவி அண்ணா', address: '12 காந்தி தெரு', phone: '9876543210' })).status, 409);

    await call(tok, 'POST', '/api/entries', { customerId: c.id, kind: 'credit', amountPaise: 30000, note: 'arisi', source: 'manual', idempotencyKey: 'addr-test-0001' });
    await call(tok, 'POST', '/api/entries', { customerId: c.id, kind: 'credit', amountPaise: 5000, note: 'paal', source: 'manual', idempotencyKey: 'addr-test-0002' });
    for (const t of ['12 Gandhi street Ravi anna paal ku 50 kuduthaar', '12 காந்தி தெரு ரவி அண்ணா பால் 50 ரூபாய் கொடுத்தார்', 'Ravi anna number 12 paid 50 for milk']) {
      const d = (await call(tok, 'POST', '/api/drafts', { transcript: t })).json.draft;
      assert.equal(d.customer.match?.id, c.id, t);
      assert.equal(d.kind, 'payment', t);
      assert.equal(d.amountPaise, 5000, t);
      assert.equal(d.appliesTo?.note, 'paal', t);
    }
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

test('AI picks one Ravi but only the street was said, and two Ravis live on it: ask (live Gemma mistake)', async () => {
  const { buildDraft } = await import('../src/parse/draft.ts');
  const customers = [{ id: 1, name: 'Ravi anna', address: '12, Gandhi street' }, { id: 2, name: 'Ravi anna', address: '14, Gandhi street' }];
  const base = { intent: 'entry' as const, customer_name: 'Ravi anna', kind: 'payment' as const, item: null, portion_text: null, candidate_ids: [] };
  let d = buildDraft({ transcript: 'Gandhi street Ravi anna 100 kuduthaar', extractor: 'local', customers,
    fields: { ...base, customer_address: 'Gandhi street', customer_id: 2, amount_text: '100' } });
  assert.equal(d.customer.match, null);
  assert.deepEqual(d.customer.candidates.map((c) => c.id).sort(), [1, 2]);
  assert.ok(d.issues.includes('ADDRESS_NEEDED'));

  // House number said after the street: that one, and 14 is not a second amount.
  d = buildDraft({ transcript: 'காந்தி தெரு 14 ரவி அண்ணா 100 கொடுத்தார்', extractor: 'local', customers,
    fields: { ...base, customer_name: 'ரவி அண்ணா', customer_address: 'காந்தி தெரு 14', customer_id: 2, amount_text: '100' } });
  assert.equal(d.customer.match?.id, 2);
  assert.equal(d.amountPaise, 10000);
  assert.ok(!d.issues.includes('MULTIPLE_AMOUNTS'));
});

test('mobile numbers: required for a new customer, saved as 10 digits, found inside spoken text', async () => {
  const { mobileNumber, findMobile } = await import('../src/parse/address.ts');
  assert.equal(mobileNumber('98765 43210'), '9876543210');
  assert.equal(mobileNumber('+91 98765-43210'), '9876543210');
  assert.equal(mobileNumber('098765 43210'), '9876543210');
  assert.equal(mobileNumber('12345 67890'), null, 'Indian mobiles start with 6-9');
  assert.equal(mobileNumber('98765'), null);
  assert.equal(findMobile('12 Gandhi street phone 98765 43210')?.number, '9876543210');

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
    let r = await call(tok, 'POST', '/api/customers', { name: 'Ravi', address: '12, Gandhi street' });
    assert.equal(r.json.error.code, 'PHONE_REQUIRED');
    r = await call(tok, 'POST', '/api/customers', { name: 'Ravi', address: '12, Gandhi street', phone: '12345' });
    assert.equal(r.json.error.code, 'PHONE_INVALID');
    r = await call(tok, 'POST', '/api/customers', { name: 'Ravi', address: '12, Gandhi street', phone: '+91 98765 43210' });
    assert.equal(r.json.customer.phone, '9876543210');
    r = await call(tok, 'PATCH', `/api/customers/${r.json.customer.id}`, { phone: '0 91234 56789' });
    assert.equal(r.json.customer.phone, '9123456789');
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
});
