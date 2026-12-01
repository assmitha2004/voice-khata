import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/app.js';

export const app = createApp();
export const key = () => randomUUID();

let n = 0;
/** Registers a new shop and returns an authed request helper. */
export async function newShop(extra: Record<string, unknown> = {}) {
  n += 1;
  const phone = `98400${String(10000 + n).slice(-5)}`;
  const res = await request(app).post('/api/auth/register').send({ shopName: `Shop ${n}`, ownerName: 'Murugan', phone, password: 'secret123', upiId: 'murugan@okaxis', ...extra });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  const token = res.body.token as string;
  const auth = { Authorization: `Bearer ${token}` };
  return {
    shop: res.body.shop,
    phone,
    get: (url: string) => request(app).get(url).set(auth),
    post: (url: string, body?: object) => { const r = request(app).post(url).set(auth); return body === undefined ? r : r.send(body); },
    raw: (url: string, type: string, data: Buffer) => request(app).post(url).set(auth).set('Content-Type', type).send(data),
    patch: (url: string, body?: object) => request(app).patch(url).set(auth).send(body ?? {}),
  };
}

export async function newCustomer(s: Awaited<ReturnType<typeof newShop>>, name = 'Ravi', note?: string) {
  const r = await s.post('/api/customers', { name, note });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return r.body.customer as { id: string; publicToken: string; balancePaise: number; name: string };
}
