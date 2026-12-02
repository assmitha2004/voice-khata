// Smart replies: the AI only writes words with {labels}; every number comes from the ledger.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server/app.ts';
import { factsFor, checkReply, fillReply, labelTable } from '../src/parse/reply.ts';
import type { Bill } from '../src/ledger.ts';

const bill: Bill = {
  opening_paise: 0, taken_paise: 56000, paid_paise: 25000, balance_paise: 31000,
  lines: [
    { id: 1, kind: 'credit', amount_paise: 50000, note: 'அரிசி', created_at: '2026-12-01T05:00:00.000Z', paid_towards_paise: 25000, applies_to: null },
    { id: 2, kind: 'credit', amount_paise: 6000, note: 'பால்', created_at: '2026-12-01T06:00:00.000Z', paid_towards_paise: 0, applies_to: null },
    { id: 3, kind: 'payment', amount_paise: 25000, note: null, created_at: '2026-12-02T05:00:00.000Z', paid_towards_paise: 0,
      applies_to: { id: 1, amount_paise: 50000, note: 'அரிசி', created_at: '2026-12-01T05:00:00.000Z' } },
  ],
};
const facts = factsFor('ரவி அண்ணா', bill, 'ta');

test('facts: amounts are blanks with real values; the AI only sees labels and meanings', () => {
  assert.equal(facts.balance!.display, '₹310');
  assert.equal(facts.balance!.speech, '310 ரூபாய்');
  assert.equal(facts.item1!.display, 'அரிசி');
  assert.equal(facts.item1_paid!.display, '₹250');
  assert.equal(facts.item1_left!.display, '₹250');
  assert.equal(facts.item2_amount!.display, '₹60');
  assert.equal(facts.pay1_amount!.towards, 'item1');
  assert.equal(facts.item2_left!.display, '₹60');
  const table = labelTable(facts);
  assert.ok(table.includes('{balance}'));
  assert.ok(table.includes('(= அரிசி)'), 'item names are shown so the wording fits');
  for (const n of ['310', '250', '500', '60', '560', 'டிசம்பர்', 'December']) assert.ok(!table.includes(n), `${n} must not reach the AI`);
});

test('a good reply is filled in with the ledger values', () => {
  const r = checkReply('{name} மொத்தம் {balance} தரணும். {item1}-க்கு {item1_paid} கொடுத்தாரு, {item2} {item2_amount} இன்னும் பாக்கி.', facts);
  assert.ok(r.ok);
  const out = fillReply(r.template, facts);
  assert.equal(out.text, 'ரவி அண்ணா மொத்தம் ₹310 தரணும். அரிசி-க்கு ₹250 கொடுத்தாரு, பால் ₹60 இன்னும் பாக்கி.');
  assert.ok(out.speech.includes('310 ரூபாய் தரணும்'));
});

test('a payment with its own item, or items taken in another sentence, is fine', () => {
  assert.ok(checkReply('{name} {balance} தரணும். {item1}-க்கு {pay1_amount} கொடுத்தாரு, {item2} {item2_amount} பாக்கி.', facts).ok);
  assert.ok(checkReply('{name} owes {balance}. Took {item1} and {item2}, and paid {pay1_amount} towards {item1}.', facts).ok);
});

test('Tamil case endings join the filled-in word', () => {
  const r = checkReply('{name} {balance} தரணும். {item2} க்கு {item2_left} பாக்கி.', facts);
  assert.ok(r.ok);
  assert.equal(fillReply(r.template, facts).text, 'ரவி அண்ணா ₹310 தரணும். பால்க்கு ₹60 பாக்கி.');
});

test('a currency word right after an amount label is dropped, not doubled', () => {
  const r = checkReply('{name} {balance} ரூபாய் தரணும்.', facts);
  assert.ok(r.ok);
  assert.equal(fillReply(r.template, facts).text, 'ரவி அண்ணா ₹310 தரணும்.');
});

test('bad AI replies are thrown away (the fixed reply is used instead)', () => {
  const bad: Array<[string, RegExp]> = [
    ['{name} 310 தரணும். {balance}', /digit/],
    ['{name} ௩௧௦ தரணும் {balance}', /digit/],                // Tamil digits
    ['{name} முந்நூறு தரணும் {balance}', /number word/],
    ['{name} owes three hundred, {balance}', /number word/],
    ['{name} பாதி கொடுத்தாரு, {balance} பாக்கி', /number word/],
    ['{name} ₹ {balance}', /currency/],
    ['{name} {total_due} தரணும்', /unknown label/],          // invented label
    ['{name} {balance தரணும்', /broken label|does not say/],
    ['{name} கணக்கு சரியா இருக்கு.', /does not say the balance/],
    ['', /empty/],
    ['{name} {balance} தரணும். {item2} எடுத்ததுக்கு {pay1_amount} கொடுத்திருக்காரு.', /ties \{pay1_amount\} to \{item2\}/], // live Gemma mistake: pay1 was for rice
    ['{name} owes {balance}. Paid {pay1_amount} for {item2}.', /ties/],
    ['{name} {balance} தரணும். {item2} {item2_amount} வாங்கினாரு, {pay1_amount} கொடுத்தாரு.', /not \{item1\}/],
    ['{name} {balance} இருக்கு. {item1} மட்டும் இன்னும் {item1_left} இருக்கு.', /only/],   // live Gemma mistake: milk is unpaid too
  ];
  for (const [reply, why] of bad) {
    const r = checkReply(reply, facts);
    assert.equal(r.ok, false, reply);
    if (!r.ok) assert.match(r.why, why, reply);
  }
});

test('nothing owed: no balance label exists, and a reply without numbers is fine', () => {
  const zero = factsFor('ரவி', { ...bill, balance_paise: 0, lines: [] }, 'ta');
  assert.equal(zero.balance, undefined);
  assert.ok(checkReply('{name} எதுவும் தர வேண்டியதில்லை.', zero).ok);
  assert.equal(checkReply('{name} {balance} தரணும்.', zero).ok, false);
});

// ---------- the endpoint, with a fake local model ----------

let next = '';
let calls = 0;
const fakeOllama = createServer(async (req, res) => {
  for await (const _ of req) { /* drain */ }
  calls++;
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ message: { content: JSON.stringify({ reply: next }) }, prompt_eval_count: 1, eval_count: 1 }));
});
const listen = async (s: Server) => {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};
let app: Server;
let A = '';
before(async () => {
  const url = await listen(fakeOllama);
  const handler = createApp({ db: openDb(':memory:'), localModel: { url, model: 'fake' }, log: () => {} });
  app = createServer((q, s) => void handler(q, s));
  A = await listen(app);
});
after(async () => { for (const s of [fakeOllama, app]) await new Promise<void>((r) => s.close(() => r())); });

const call = (tok: string | null, method: string, path: string, body?: unknown) => fetch(A + path, {
  method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));

test('POST /api/replies: AI words + ledger numbers; a bad reply falls back', async () => {
  const tok = (await call(null, 'POST', '/api/shops', { name: 'S' })).body.token;
  assert.equal((await call(tok, 'GET', '/api/shop')).body.features.smartReplies, true);
  const c = (await call(tok, 'POST', '/api/customers', { name: 'Ravi anna', address: '1, Test street', phone: '9876543210' })).body.customer;
  await call(tok, 'POST', '/api/entries', { customerId: c.id, kind: 'credit', amountPaise: 50000, note: 'arisi', source: 'manual', idempotencyKey: 'reply-test-key-0001' });
  await call(tok, 'POST', '/api/entries', { customerId: c.id, kind: 'payment', amountPaise: 20000, source: 'manual', idempotencyKey: 'reply-test-key-0002' });

  next = '{name} still has to give {balance}. Took {item1} for {item1_amount} and paid {pay1_amount}.';
  let r = await call(tok, 'POST', '/api/replies', { customerId: c.id, transcript: 'Ravi evlo tharanum', lang: 'en' });
  assert.equal(r.status, 200);
  assert.ok(r.body.reply, r.body.why);
  assert.equal(r.body.reply.text, 'Ravi anna still has to give ₹300. Took arisi for ₹500 and paid ₹200.');
  assert.equal(r.body.reply.speech, 'Ravi anna still has to give 300 rupees. Took arisi for 500 rupees and paid 200 rupees.');

  next = '{name} has to give 250.'; // the AI made up a number
  r = await call(tok, 'POST', '/api/replies', { customerId: c.id, transcript: 'Ravi evlo tharanum', lang: 'en' });
  assert.equal(r.body.reply, null);
  assert.match(r.body.why, /digit/);

  assert.equal((await call(tok, 'POST', '/api/replies', { customerId: 9999, transcript: 'x', lang: 'en' })).status, 404);
  assert.equal(calls, 2);
});
