// The question menu: last payment, last purchase, a period's totals, who owes most, money collected.
// Offline rules pick the question; the server answers from the ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server/app.ts';
import { findAsk } from '../src/parse/asks.ts';
import { ruleExtract } from '../src/parse/rules.ts';
import { periodRange } from '../src/queries.ts';
import { planLastPayment, planTopDebtors, checkReply, fillReply } from '../src/parse/reply.ts';

test('question type from many ways of asking', () => {
  const cases: Array<[string, string, string | null]> = [
    ['Ravi kadaisiya eppo kuduthaaru', 'last_payment', null],
    ['ரவி அண்ணா கடைசியா எப்போ கொடுத்தார்', 'last_payment', null],
    ['when did Ravi last pay', 'last_payment', null],
    ['Ravi kadaisiya eppo paal vaanginaaru', 'last_purchase', null],
    ['indha maasam Ravi evlo vaanginaaru', 'period', 'month'],
    ['Ravi intha vaaram evlo kuduthaar', 'period', 'week'],
    ['yaaru romba baaki', 'top_debtors', null],
    ['யாரு அதிகம் பாக்கி', 'top_debtors', null],
    ['who owes the most', 'top_debtors', null],
    ['inniku evlo vasool', 'collection', 'today'],
    ['இன்னைக்கு எவ்வளவு வசூல்', 'collection', 'today'],
    ['nethu evlo vandhuchu', 'collection', 'yesterday'],
  ];
  for (const [t, ask, period] of cases) assert.deepEqual(findAsk(t), { ask, period }, t);
  assert.equal(findAsk('Ravi evlo tharanum'), null);

  const x = ruleExtract('Ravi anna kadaisiya eppo paal vaanginaaru');
  assert.deepEqual([x.intent, x.ask, x.customer_name, x.item], ['question', 'last_purchase', 'Ravi anna', 'paal']);
  const y = ruleExtract('yaaru romba baaki');
  assert.deepEqual([y.intent, y.ask, y.customer_name], ['question', 'top_debtors', null]);
  const z = ruleExtract('Ravi kitta inniku evlo vandhuchu');
  assert.deepEqual([z.ask, z.period, z.customer_name], ['period', 'today', 'Ravi']);
});

test('"today" is the shop’s day in India time', () => {
  const now = new Date('2026-12-02T20:00:00Z'); // 1:30 am on 3 Dec in India
  assert.equal(periodRange('today', now).from, '2026-12-02T18:30:00.000Z');
  assert.equal(periodRange('yesterday', now).to, '2026-12-02T18:30:00.000Z');
  assert.equal(periodRange('month', now).from, '2026-11-30T18:30:00.000Z');
  assert.equal(periodRange('week', now).from, '2026-11-29T18:30:00.000Z'); // Monday 30 Nov, India time
});

test('smart reply plans: the AI must say what was asked', () => {
  const plan = planLastPayment('Ravi', { amount_paise: 20000, created_at: '2026-12-01T05:00:00Z', applies_to_note: null }, 30000, 'en')!;
  assert.equal(checkReply('{name} paid {pay_amount}.', plan.facts, plan.must).ok, false, 'no date');
  const ok = checkReply('{name} last paid {pay_amount} on {pay_date}; still owes {balance}.', plan.facts, plan.must);
  assert.ok(ok.ok);
  assert.equal(fillReply(ok.template, plan.facts).text, 'Ravi last paid ₹200 on 1 December; still owes ₹300.');
  const top = planTopDebtors([{ name: 'Ravi', balance_paise: 50000 }, { name: 'Lakshmi', balance_paise: 20000 }], 2, 70000, 'ta')!;
  const r = checkReply('{cust1} தான் அதிகம், {cust1_balance}. {count} பேர் மொத்தம் {total}.', top.facts, top.must);
  assert.ok(r.ok);
  assert.equal(fillReply(r.template, top.facts).text, 'Ravi தான் அதிகம், ₹500. 2 பேர் மொத்தம் ₹700.');
});

test('API answers each question from the ledger', async () => {
  const handler = createApp({ db: openDb(':memory:'), log: () => {} });
  const srv = createServer((q, s) => void handler(q, s));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const A = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const call = async (tok: string | null, method: string, path: string, body?: unknown) =>
    (await (await fetch(A + path, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })).json()) as any;
  let k = 0;
  const entry = (tok: string, customerId: number, kind: string, amountPaise: number, note: string | null = null) =>
    call(tok, 'POST', '/api/entries', { customerId, kind, amountPaise, note, source: 'manual', idempotencyKey: `asks-test-${++k}-xxxx` });
  const ask = async (tok: string, transcript: string) => (await call(tok, 'POST', '/api/drafts', { transcript })).answer;
  try {
    const tok = (await call(null, 'POST', '/api/shops', { name: 'S' })).token;
    const ravi = (await call(tok, 'POST', '/api/customers', { name: 'Ravi anna', address: '12, Gandhi street', phone: '9876543210' })).customer;
    const lak = (await call(tok, 'POST', '/api/customers', { name: 'Lakshmi akka', address: '3, Market road', phone: '9876543210' })).customer;
    await entry(tok, ravi.id, 'credit', 30000, 'arisi');
    await entry(tok, ravi.id, 'credit', 5000, 'paal');
    await entry(tok, ravi.id, 'payment', 10000);
    await entry(tok, lak.id, 'credit', 80000, 'ennai');
    await entry(tok, lak.id, 'payment', 5000);

    let a = await ask(tok, 'Ravi anna kadaisiya eppo kuduthaaru');
    assert.equal(a.ask, 'last_payment');
    assert.equal(a.accounts[0].asked.lastPayment.amountPaise, 10000);

    a = await ask(tok, 'Ravi anna kadaisiya eppo milk vaanginaaru');
    assert.equal(a.ask, 'last_purchase');
    assert.equal(a.accounts[0].asked.lastPurchase.note, 'paal', '"milk" finds "paal"');

    a = await ask(tok, 'indha maasam Ravi anna evlo vaanginaaru');
    assert.equal(a.ask, 'period');
    assert.deepEqual([a.accounts[0].asked.takenPaise, a.accounts[0].asked.paidPaise], [35000, 10000]);

    a = await ask(tok, 'yaaru romba baaki');
    assert.equal(a.ask, 'top_debtors');
    assert.deepEqual(a.shop.top.map((d: any) => [d.customer.name, d.balancePaise]), [['Lakshmi akka', 75000], ['Ravi anna', 25000]]);
    assert.equal(a.shop.totalPaise, 100000);

    a = await ask(tok, 'inniku evlo vasool');
    assert.equal(a.ask, 'collection');
    assert.deepEqual([a.shop.paidPaise, a.shop.payments, a.shop.takenPaise], [15000, 2, 115000]);

    // Undone entries don't count.
    const pay = await entry(tok, lak.id, 'payment', 1000);
    await call(tok, 'POST', `/api/entries/${pay.entry.id}/reverse`, { idempotencyKey: 'asks-test-reverse-1' });
    a = await ask(tok, 'inniku evlo vasool');
    assert.equal(a.shop.paidPaise, 15000);
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
});
