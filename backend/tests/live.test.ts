import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as connect, type Socket } from 'socket.io-client';
import { pool } from '../src/db/pool.js';
import { RETENTION_DAYS, runRetention } from '../src/jobs.js';
import { attachRealtime, closeRealtime } from '../src/realtime.js';
import { app, key, newCustomer, newShop } from './helpers.js';

let server: Server;
let url: string;
beforeAll(async () => {
  server = createServer(app);
  attachRealtime(server);
  await new Promise<void>((r) => server.listen(0, r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await closeRealtime();
  await new Promise((r) => server.close(r));
});

function socket(auth: object): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = connect(url, { path: '/api/socket.io', auth, transports: ['websocket'], forceNew: true });
    s.once('ready', () => resolve(s));
    s.once('denied', () => reject(new Error('denied')));
    s.once('connect_error', reject);
  });
}
const nextEvent = (s: Socket) => new Promise<unknown>((r) => s.once('changed', r));

describe('live updates', () => {
  it('pushes changes to the shop and to that customer’s open link only', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s, 'Ravi');
    const lakshmi = await newCustomer(s, 'Lakshmi');
    const login = await request(app).post('/api/auth/login').send({ phone: s.phone, password: 'secret123' });
    const shopSock = await socket({ token: login.body.token });
    const raviSock = await socket({ customerToken: ravi.publicToken });
    const lakshmiSock = await socket({ customerToken: lakshmi.publicToken });
    let lakshmiGot = false;
    lakshmiSock.on('changed', () => { lakshmiGot = true; });

    const shopEv = nextEvent(shopSock);
    const raviEv = nextEvent(raviSock);
    await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '250', idempotencyKey: key() });
    expect(await shopEv).toEqual({ type: 'ledger', customerId: ravi.id });
    expect(await raviEv).toEqual({ type: 'ledger' });
    await new Promise((r) => setTimeout(r, 150));
    expect(lakshmiGot).toBe(false);
    for (const x of [shopSock, raviSock, lakshmiSock]) x.close();
  });

  it('rejects sockets without valid credentials', async () => {
    await expect(socket({ token: 'nope' })).rejects.toThrow();
    await expect(socket({ customerToken: 'not-a-real-token-123' })).rejects.toThrow();
  });
});

describe('customer "I’ve paid" claims', () => {
  it('counts only after the shop confirms, and double-confirming records one payment', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s, 'Ravi');
    await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '250', idempotencyKey: key() });
    const claim = await request(app).post(`/api/public/c/${ravi.publicToken}/claim`).send({ amount: '250', upiRef: '4321' });
    expect(claim.status).toBe(201);
    const dup = await request(app).post(`/api/public/c/${ravi.publicToken}/claim`).send({ amount: '250' });
    expect(dup.status).toBe(409);
    expect((await request(app).get(`/api/public/c/${ravi.publicToken}`)).body).toMatchObject({ balancePaise: 25000, pendingClaim: { amountPaise: 25000 } });

    const list = await s.get('/api/claims');
    expect(list.body.claims).toHaveLength(1);
    const id = list.body.claims[0].id;
    const results = await Promise.all([s.post(`/api/claims/${id}/confirm`), s.post(`/api/claims/${id}/confirm`), s.post(`/api/claims/${id}/confirm`)]);
    expect(results.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM entries WHERE customer_id = $1 AND type = 'PAYMENT'`, [ravi.id]);
    expect(rows[0].n).toBe(1);
    const after = await request(app).get(`/api/public/c/${ravi.publicToken}`);
    expect(after.body).toMatchObject({ balancePaise: 0, pendingClaim: null, upiLink: null });
  });

  it('a rejected claim changes nothing', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s, 'Ravi');
    await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '100', idempotencyKey: key() });
    await request(app).post(`/api/public/c/${ravi.publicToken}/claim`).send({ amount: '100' });
    const id = (await s.get('/api/claims')).body.claims[0].id;
    expect((await s.post(`/api/claims/${id}/reject`)).status).toBe(200);
    expect((await s.post(`/api/claims/${id}/confirm`)).status).toBe(409);
    expect((await s.get(`/api/customers/${ravi.id}`)).body.customer.balancePaise).toBe(10000);
  });
});

describe('reminders', () => {
  it('lists customers with old dues, once per few days', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s, 'Ravi');
    const fresh = await newCustomer(s, 'Fresh');
    const old = new Date(Date.now() - 10 * 86_400_000).toISOString();
    await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '300', occurredAt: old, idempotencyKey: key() });
    await s.post('/api/entries', { customerId: fresh.id, type: 'CREDIT', amount: '50', idempotencyKey: key() });
    const r = await s.get('/api/reminders');
    expect(r.body.afterDays).toBe(7);
    expect(r.body.due.map((d: { name: string }) => d.name)).toEqual(['Ravi']);
    expect(r.body.due[0]).toMatchObject({ days: 10, balancePaise: 30000 });
    expect(r.body.due[0].whatsappUrl).toContain('wa.me');
    expect(decodeURIComponent(r.body.due[0].whatsappUrl)).toContain('₹300');
    await s.post(`/api/reminders/${ravi.id}/sent`);
    expect((await s.get('/api/reminders')).body.due).toHaveLength(0);
    await s.patch('/api/auth/me', {});
  });
});

describe('retention job', () => {
  it('deletes unconfirmed clips and old proof of settled accounts, keeping the money record', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s, 'Ravi');
    const img = Buffer.from('fake-image');
    const photo = await s.raw('/api/media/photo', 'image/webp', img);
    const keep = await s.raw('/api/media/photo', 'image/webp', img);
    const orphan = await s.raw('/api/media/photo', 'image/webp', img);
    const old = new Date(Date.now() - (RETENTION_DAYS + 5) * 86_400_000).toISOString();
    const settledEntry = await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '100', occurredAt: old, photoMediaId: photo.body.id, idempotencyKey: key() });
    await s.post('/api/entries', { customerId: ravi.id, type: 'PAYMENT', amount: '100', idempotencyKey: key() });
    // A recent entry for a customer who still owes: its proof must stay.
    const lakshmi = await newCustomer(s, 'Lakshmi');
    await s.post('/api/entries', { customerId: lakshmi.id, type: 'CREDIT', amount: '100', occurredAt: old, photoMediaId: keep.body.id, idempotencyKey: key() });
    await pool.query(`UPDATE media SET created_at = now() - interval '2 days' WHERE id = $1`, [orphan.body.id]);

    const result = await runRetention();
    expect(result).toMatchObject({ orphans: 1, settled: 1 });
    const { rows } = await pool.query('SELECT id FROM media WHERE id = ANY($1)', [[photo.body.id, keep.body.id, orphan.body.id]]);
    expect(rows.map((r) => r.id)).toEqual([keep.body.id]);
    const e = await s.get(`/api/entries/${settledEntry.body.entry.id}`);
    expect(e.body.entry).toMatchObject({ amountPaise: 10000, photoMediaId: null });
  });
});
