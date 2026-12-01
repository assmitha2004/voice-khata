import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { pool } from '../src/db/pool.js';
import { balanceFromHistory } from '../src/modules/entries/ledger.js';
import { app, key, newCustomer, newShop } from './helpers.js';

describe('auth', () => {
  it('registers, rejects a duplicate phone, and logs in', async () => {
    const s = await newShop();
    expect(s.shop).toMatchObject({ ownerName: 'Murugan', upiId: 'murugan@okaxis' });
    const dup = await request(app).post('/api/auth/register').send({ shopName: 'X', ownerName: 'Y', phone: s.phone, password: 'secret123' });
    expect(dup.status).toBe(409);
    const bad = await request(app).post('/api/auth/login').send({ phone: s.phone, password: 'wrong-pass' });
    expect(bad.status).toBe(401);
    const ok = await request(app).post('/api/auth/login').send({ phone: `+91 ${s.phone}`, password: 'secret123' });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTruthy();
  });

  it('rejects requests without a token', async () => {
    expect((await request(app).get('/api/customers')).status).toBe(401);
    expect((await request(app).get('/api/customers').set('Authorization', 'Bearer nope')).status).toBe(401);
  });
});

describe('ledger', () => {
  it('credits raise and payments lower the balance', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s);
    const c1 = await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '250', items: ['rice', 'oil'], idempotencyKey: key() });
    expect(c1.status).toBe(201);
    expect(c1.body).toMatchObject({ balancePaise: 25000, entry: { type: 'CREDIT', amountPaise: 25000, deltaPaise: 25000, items: ['rice', 'oil'] } });
    const p1 = await s.post('/api/entries', { customerId: ravi.id, type: 'PAYMENT', amount: '100.50', idempotencyKey: key() });
    expect(p1.body.balancePaise).toBe(14950);
    const detail = await s.get(`/api/customers/${ravi.id}`);
    expect(detail.body.customer.balancePaise).toBe(14950);
    expect(detail.body.entries).toHaveLength(2);
    expect(await balanceFromHistory(ravi.id)).toBe(14950);
  });

  it('rejects bad amounts', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s);
    for (const amount of ['0', '-10', 'ten', '1.005', '99999999']) {
      const r = await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount, idempotencyKey: key() });
      expect(r.status, `amount ${amount}`).toBe(400);
    }
  });

  it('the same idempotency key never records twice (safe retries)', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s);
    const k = key();
    const body = { customerId: ravi.id, type: 'PAYMENT', amount: '500', idempotencyKey: k };
    const first = await s.post('/api/entries', body);
    const retry = await s.post('/api/entries', body);
    expect(first.status).toBe(201);
    expect(retry.status).toBe(200);
    expect(retry.body.replayed).toBe(true);
    expect(retry.body.entry.id).toBe(first.body.entry.id);
    expect(retry.body.balancePaise).toBe(-50000);
  });

  it('20 simultaneous retries with one key create exactly one entry', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s);
    const body = { customerId: ravi.id, type: 'CREDIT', amount: '10', idempotencyKey: key() };
    const results = await Promise.all(Array.from({ length: 20 }, () => s.post('/api/entries', body)));
    expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    expect(new Set(results.map((r) => r.body.entry.id)).size).toBe(1);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM entries WHERE customer_id = $1', [ravi.id]);
    expect(rows[0].n).toBe(1);
    expect(await balanceFromHistory(ravi.id)).toBe(1000);
  });

  it('50 simultaneous entries for one customer keep the cached balance exact', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s);
    // 30 credits of ₹10 and 20 payments of ₹7.25, all at once.
    const reqs = [
      ...Array.from({ length: 30 }, () => ({ customerId: ravi.id, type: 'CREDIT', amount: '10', idempotencyKey: key() })),
      ...Array.from({ length: 20 }, () => ({ customerId: ravi.id, type: 'PAYMENT', amount: '7.25', idempotencyKey: key() })),
    ];
    const results = await Promise.all(reqs.map((b) => s.post('/api/entries', b)));
    expect(results.every((r) => r.status === 201)).toBe(true);
    const expected = 30 * 1000 - 20 * 725;
    const detail = await s.get(`/api/customers/${ravi.id}`);
    expect(detail.body.customer.balancePaise).toBe(expected);
    expect(await balanceFromHistory(ravi.id)).toBe(expected);
  });

  it('a mistake is cancelled with a reversal, once, and history is kept', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s);
    const wrong = await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '2500', idempotencyKey: key() });
    await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '250', idempotencyKey: key() });
    const rev = await s.post(`/api/entries/${wrong.body.entry.id}/reverse`, { reason: 'typed an extra zero', idempotencyKey: key() });
    expect(rev.status).toBe(201);
    expect(rev.body).toMatchObject({ balancePaise: 25000, entry: { type: 'REVERSAL', deltaPaise: -250000, reversesId: wrong.body.entry.id } });
    const again = await s.post(`/api/entries/${wrong.body.entry.id}/reverse`, { idempotencyKey: key() });
    expect(again.status).toBe(409);
    const revRev = await s.post(`/api/entries/${rev.body.entry.id}/reverse`, { idempotencyKey: key() });
    expect(revRev.status).toBe(400);
    const detail = await s.get(`/api/customers/${ravi.id}`);
    expect(detail.body.entries).toHaveLength(3);
    expect(detail.body.entries.find((e: { id: string }) => e.id === wrong.body.entry.id).reversedBy).toBe(rev.body.entry.id);
    expect(await balanceFromHistory(ravi.id)).toBe(25000);
  });

  it('a shop cannot see or write another shop’s customers', async () => {
    const a = await newShop();
    const b = await newShop();
    const ravi = await newCustomer(a);
    const write = await b.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '100', idempotencyKey: key() });
    expect(write.status).toBe(404);
    expect((await b.get(`/api/customers/${ravi.id}`)).status).toBe(404);
    expect((await b.get('/api/customers')).body.customers).toHaveLength(0);
    expect(await balanceFromHistory(ravi.id)).toBe(0);
  });

  it('the database refuses an entry whose delta does not match its type', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s);
    await expect(pool.query(
      `INSERT INTO entries (shop_id, customer_id, type, amount_paise, delta_paise, idempotency_key) VALUES ($1, $2, 'CREDIT', 100, -100, 'manual-1')`,
      [s.shop.id, ravi.id],
    )).rejects.toThrow(/check constraint/);
  });
});

describe('customers', () => {
  it('lists by balance, searches, and finds who is meant by a spoken name', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s, 'Ravi', 'Gandhi Street');
    const lakshmi = await newCustomer(s, 'Lakshmi');
    await newCustomer(s, 'Selvam');
    await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '250', idempotencyKey: key() });
    await s.post('/api/entries', { customerId: lakshmi.id, type: 'CREDIT', amount: '1200', idempotencyKey: key() });
    const list = await s.get('/api/customers');
    expect(list.body.customers.map((c: { name: string }) => c.name)).toEqual(['Lakshmi', 'Ravi', 'Selvam']);
    expect(list.body.customers[0].oldestUnpaidAt).toBeTruthy();
    expect(list.body.customers[2].oldestUnpaidAt).toBeNull();
    const owing = await s.get('/api/customers?owing=true');
    expect(owing.body.customers).toHaveLength(2);
    const search = await s.get('/api/customers?q=laks');
    expect(search.body.customers.map((c: { name: string }) => c.name)).toEqual(['Lakshmi']);
    const m = await s.get('/api/customers/match?name=Ravi%20anna');
    expect(m.body).toMatchObject({ kind: 'exact', customer: { id: ravi.id } });
  });

  it('oldest unpaid date follows first-in-first-out', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s);
    const day = (d: number) => new Date(Date.UTC(2026, 10, d, 6)).toISOString();
    await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '100', occurredAt: day(1), idempotencyKey: key() });
    await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '200', occurredAt: day(5), idempotencyKey: key() });
    // Paying 100 clears the 1 Nov credit, so the 5 Nov one is now the oldest unpaid.
    await s.post('/api/entries', { customerId: ravi.id, type: 'PAYMENT', amount: '100', occurredAt: day(6), idempotencyKey: key() });
    const r = await s.get(`/api/customers/${ravi.id}`);
    expect(r.body.customer.oldestUnpaidAt).toBe(day(5));
  });
});

describe('daily summary', () => {
  it('totals the day and nets out reversals', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s);
    const lakshmi = await newCustomer(s, 'Lakshmi');
    await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '250', idempotencyKey: key() });
    const oops = await s.post('/api/entries', { customerId: lakshmi.id, type: 'CREDIT', amount: '999', idempotencyKey: key() });
    await s.post(`/api/entries/${oops.body.entry.id}/reverse`, { idempotencyKey: key() });
    await s.post('/api/entries', { customerId: lakshmi.id, type: 'CREDIT', amount: '1200', idempotencyKey: key() });
    await s.post('/api/entries', { customerId: lakshmi.id, type: 'PAYMENT', amount: '500', idempotencyKey: key() });
    const r = await s.get('/api/summary');
    expect(r.body).toMatchObject({
      givenOnCreditPaise: 145000,
      collectedPaise: 50000,
      outstandingPaise: 25000 + 70000,
      customersOwing: 2,
      topOwing: [{ name: 'Lakshmi', balancePaise: 70000 }, { name: 'Ravi', balancePaise: 25000 }],
    });
  });
});

describe('customer link', () => {
  it('shows only that customer’s khata, with a UPI link, and can be rotated', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s);
    await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '250', items: ['rice'], idempotencyKey: key() });
    const pub = await request(app).get(`/api/public/c/${ravi.publicToken}`);
    expect(pub.status).toBe(200);
    expect(pub.body).toMatchObject({ customerName: 'Ravi', balancePaise: 25000, entries: [{ type: 'CREDIT', items: ['rice'], cancelled: false }] });
    expect(pub.body.upiLink).toContain('am=250.00');
    expect(JSON.stringify(pub.body)).not.toContain(ravi.id);
    const rotated = await s.post(`/api/customers/${ravi.id}/rotate-link`);
    expect((await request(app).get(`/api/public/c/${ravi.publicToken}`)).status).toBe(404);
    expect((await request(app).get(`/api/public/c/${rotated.body.customer.publicToken}`)).status).toBe(200);
  });
});
