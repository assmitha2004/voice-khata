import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server/app.ts';
import { upiPayLink } from '../src/upi.ts';

let server: Server;
let base: string;
const logs: string[] = [];

before(async () => {
  const app = createApp({ db: openDb(':memory:'), publicUrl: 'https://khata.test', draftsPerMinute: 5, log: (m) => logs.push(m) });
  server = createServer((req, res) => void app(req, res));
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((r) => server.close(() => r())));

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json()) as any, headers: res.headers };
}

async function newShop(name = 'Murugan Stores', upiVpa: string | null = 'murugan@okaxis') {
  const r = await call('POST', '/api/shops', { name, upiVpa });
  assert.equal(r.status, 201);
  return r.json as { shop: { id: number }; token: string };
}
const key = () => crypto.randomUUID();

test('signup returns a token once and never leaks its hash', async () => {
  const { shop, token } = await newShop();
  assert.match(token, /^vk_/);
  const me = await call('GET', '/api/shop', undefined, token);
  assert.equal(me.json.shop.id, shop.id);
  assert.equal(JSON.stringify(me.json).includes('hash'), false);
});

test('shop endpoints require a valid token', async () => {
  assert.equal((await call('GET', '/api/customers')).status, 401);
  assert.equal((await call('GET', '/api/customers', undefined, 'vk_' + 'x'.repeat(32))).status, 401);
});

test('full flow: speak -> draft -> confirm -> balance -> customer link', async () => {
  const { token } = await newShop();
  const add = await call('POST', '/api/customers', { name: 'Ravi Anna', address: '1, Test street', phone: '9876543210' }, token);
  assert.equal(add.status, 201);
  const ravi = add.json.customer;
  assert.match(ravi.shareUrl, /^https:\/\/khata\.test\/c\/[A-Za-z0-9_-]{22}$/);

  // 1. speech -> draft (offline rules: no AI client configured)
  const d = await call('POST', '/api/drafts', { transcript: 'Ravi anna ku 250, arisi' }, token);
  assert.equal(d.status, 200);
  const draft = d.json.draft;
  assert.equal(draft.ready, true);
  assert.equal(draft.amountPaise, 25000);
  assert.equal(draft.amountDisplay, '₹250');
  assert.equal(draft.customer.match.id, ravi.id);

  // 2. drafts save nothing
  assert.equal((await call('GET', `/api/customers/${ravi.id}`, undefined, token)).json.entries.length, 0);

  // 3. one-tap confirm; a double tap / network retry saves only once
  const confirm = { customerId: draft.customer.match.id, kind: draft.kind, amountPaise: draft.amountPaise, note: draft.item,
    source: 'voice', transcript: draft.transcript, idempotencyKey: draft.idempotencyKey };
  const c1 = await call('POST', '/api/entries', confirm, token);
  const c2 = await call('POST', '/api/entries', confirm, token);
  assert.equal(c1.status, 201);
  assert.equal(c2.status, 200);
  assert.equal(c2.json.duplicate, true);
  assert.equal(c2.json.entry.id, c1.json.entry.id);
  assert.equal(c2.json.balancePaise, 25000);

  // 4. payment
  const pay = await call('POST', '/api/entries', { customerId: ravi.id, kind: 'payment', amountPaise: 10000, source: 'manual', idempotencyKey: key() }, token);
  assert.equal(pay.json.balanceDisplay, '₹150');

  // 5. customer's private link: no login, balance + history + UPI link
  const shareToken = ravi.shareUrl.split('/c/')[1];
  const pub = await call('GET', `/api/public/${shareToken}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.json.balancePaise, 15000);
  assert.equal(pub.json.entries.length, 2);
  assert.equal(pub.json.upiLink, 'upi://pay?pa=murugan%40okaxis&pn=Murugan%20Stores&am=150.00&cu=INR&tn=Khata%20Ravi%20Anna');
  assert.equal(pub.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(JSON.stringify(pub.json).includes('transcript'), false, 'public page must not expose raw transcripts');
  assert.equal(JSON.stringify(pub.json).includes('phone'), false);
});

test('questions are answered from the ledger, with reversals excluded', async () => {
  const { token } = await newShop('Question Stores');
  const ravi = (await call('POST', '/api/customers', { name: 'Ravi Anna', address: '1, Test street', phone: '9876543210' }, token)).json.customer;
  const add = (kind: string, amountPaise: number) =>
    call('POST', '/api/entries', { customerId: ravi.id, kind, amountPaise, source: 'manual', idempotencyKey: key() }, token);

  // before any payment
  await add('credit', 25000);
  let a = (await call('POST', '/api/drafts', { transcript: 'Ravi anna kuduthaara' }, token)).json;
  assert.equal(a.draft, undefined);
  assert.equal(a.answer.status, 'matched');
  assert.equal(a.answer.accounts[0].balancePaise, 25000);
  assert.equal(a.answer.accounts[0].lastPayment, null);

  // a payment, then a mistaken payment that is reversed: the answer ignores the reversed one
  await add('payment', 10000);
  const wrong = (await add('payment', 99900)).json.entry;
  await call('POST', `/api/entries/${wrong.id}/reverse`, { idempotencyKey: key() }, token);
  a = (await call('POST', '/api/drafts', { transcript: 'did Ravi anna pay?' }, token)).json.answer;
  assert.equal(a.accounts[0].balancePaise, 15000);
  assert.equal(a.accounts[0].paidTotalPaise, 10000);
  assert.equal(a.accounts[0].lastPayment.amountPaise, 10000);

  // asking about someone unknown never invents an account
  a = (await call('POST', '/api/drafts', { transcript: 'Selvam evlo baaki' }, token)).json.answer;
  assert.equal(a.status, 'not_found');
  assert.deepEqual(a.accounts, []);

  // a normal entry sentence still gives a draft, and questions save nothing
  const d = (await call('POST', '/api/drafts', { transcript: 'Ravi anna ku 50' }, token)).json;
  assert.equal(d.draft.intent, 'entry');
  const hist = (await call('GET', `/api/customers/${ravi.id}`, undefined, token)).json.entries;
  assert.equal(hist.length, 4);
});

test('reusing an idempotency key for a different amount is a 409', async () => {
  const { token } = await newShop();
  const c = (await call('POST', '/api/customers', { name: 'Lakshmi', address: '1, Test street', phone: '9876543210' }, token)).json.customer;
  const k = key();
  await call('POST', '/api/entries', { customerId: c.id, kind: 'credit', amountPaise: 5000, source: 'manual', idempotencyKey: k }, token);
  const r = await call('POST', '/api/entries', { customerId: c.id, kind: 'credit', amountPaise: 9000, source: 'manual', idempotencyKey: k }, token);
  assert.equal(r.status, 409);
  assert.equal(r.json.error.code, 'IDEMPOTENCY_CONFLICT');
});

test('reverse an entry; second reverse is refused', async () => {
  const { token } = await newShop();
  const c = (await call('POST', '/api/customers', { name: 'Selvam', address: '1, Test street', phone: '9876543210' }, token)).json.customer;
  const e = (await call('POST', '/api/entries', { customerId: c.id, kind: 'credit', amountPaise: 4000, source: 'manual', idempotencyKey: key() }, token)).json.entry;
  const r1 = await call('POST', `/api/entries/${e.id}/reverse`, { idempotencyKey: key(), note: 'wrong person' }, token);
  assert.equal(r1.status, 201);
  assert.equal(r1.json.balancePaise, 0);
  const r2 = await call('POST', `/api/entries/${e.id}/reverse`, { idempotencyKey: key() }, token);
  assert.equal(r2.status, 409);
  const hist = (await call('GET', `/api/customers/${c.id}`, undefined, token)).json.entries;
  assert.equal(hist.length, 2);
  assert.equal(hist.find((x: any) => x.id === e.id).reversed, true);
});

test('shops are isolated from each other', async () => {
  const a = await newShop('A');
  const b = await newShop('B');
  const c = (await call('POST', '/api/customers', { name: 'Ravi', address: '1, Test street', phone: '9876543210' }, a.token)).json.customer;
  assert.equal((await call('GET', `/api/customers/${c.id}`, undefined, b.token)).status, 404);
  const r = await call('POST', '/api/entries', { customerId: c.id, kind: 'credit', amountPaise: 100, source: 'manual', idempotencyKey: key() }, b.token);
  assert.equal(r.status, 404);
  assert.equal((await call('GET', '/api/customers', undefined, b.token)).json.customers.length, 0);
});

test('input validation: floats, unknown fields, bad JSON, wrong content type', async () => {
  const { token } = await newShop();
  const c = (await call('POST', '/api/customers', { name: 'Ravi', address: '1, Test street', phone: '9876543210' }, token)).json.customer;
  const base = { customerId: c.id, kind: 'credit', source: 'manual', idempotencyKey: key() };
  assert.equal((await call('POST', '/api/entries', { ...base, amountPaise: 250.5 }, token)).status, 400);
  assert.equal((await call('POST', '/api/entries', { ...base, amountPaise: -100 }, token)).status, 400);
  assert.equal((await call('POST', '/api/entries', { ...base, amountPaise: 100, balance: 0 }, token)).status, 400);
  assert.equal((await call('POST', '/api/customers', { name: 'ravi', address: '1, Test street', phone: '9876543210' }, token)).status, 409);
  const bad = await fetch(base_() + '/api/customers', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: '{oops' });
  assert.equal(bad.status, 400);
  const wrongType = await fetch(base_() + '/api/customers', { method: 'POST', headers: { 'content-type': 'text/plain', authorization: `Bearer ${token}` }, body: 'x' });
  assert.equal(wrongType.status, 415);
});
const base_ = () => base;

test('public link: unknown token 404, no UPI link when nothing is due or no UPI ID', async () => {
  assert.equal((await call('GET', '/api/public/' + 'a'.repeat(22))).status, 404);
  const { token } = await newShop('No UPI', null);
  const c = (await call('POST', '/api/customers', { name: 'Ravi', address: '1, Test street', phone: '9876543210' }, token)).json.customer;
  await call('POST', '/api/entries', { customerId: c.id, kind: 'credit', amountPaise: 100, source: 'manual', idempotencyKey: key() }, token);
  assert.equal((await call('GET', '/api/public/' + c.shareUrl.split('/c/')[1])).json.upiLink, null);
});

test('draft endpoint is rate-limited per shop', async () => {
  const { token } = await newShop();
  const statuses = [];
  for (let i = 0; i < 7; i++) statuses.push((await call('POST', '/api/drafts', { transcript: 'Ravi ku 10' }, token)).status);
  assert.deepEqual(statuses.slice(0, 5), [200, 200, 200, 200, 200]);
  assert.equal(statuses[6], 429);
});

test('logs never contain customer share tokens', () => {
  assert.ok(logs.length > 0);
  assert.equal(logs.some((l) => /\/api\/public\/[A-Za-z0-9_-]{22}/.test(l)), false);
});

test('unknown route 404, wrong method 405', async () => {
  assert.equal((await call('GET', '/nope')).status, 404);
  assert.equal((await call('DELETE', '/api/customers')).status, 405);
});

test('upiPayLink omits amount when nothing is due', () => {
  assert.equal(upiPayLink({ vpa: 'a@b', payeeName: 'X' }), 'upi://pay?pa=a%40b&pn=X&cu=INR');
});
