// The public demo shop: what someone sees when they open the live link with no account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server/app.ts';
import { seedDemo, demoExists, DEMO_TOKEN, DEMO_SHOP_NAME } from '../src/demo.ts';
import { listCustomers, getBalancePaise, getBill } from '../src/ledger.ts';
import { shopForToken } from '../src/auth.ts';

const listen = async (s: Server) => {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};

/** Balances the seed is written to produce; if these drift the demo stops telling a coherent story. */
const EXPECTED: Record<string, number> = {
  'ரவி அண்ணா': 11000,    // 250 + 60 taken, 200 paid
  'Lakshmi akka': 37000, // 500 + 120 taken, 250 paid against the rice
  'Murugan': 0,          // settled in full
  'Selvi akka': 60000,   // 1200 taken, 300 + 300 paid
  'Fathima': 15000,
  'Karthik': 9000,
};

test('seeding fills an empty notebook with a shop a visitor can actually use', () => {
  const db = openDb(':memory:');
  try {
    assert.equal(demoExists(db), false);
    assert.equal(seedDemo(db), DEMO_TOKEN);
    assert.equal(demoExists(db), true);

    const shop = shopForToken(db, DEMO_TOKEN);
    assert.ok(shop, 'the fixed demo key logs in');
    assert.equal(shop.name, DEMO_SHOP_NAME);
    assert.ok(shop.upi_vpa, 'a UPI id is set, so the customer pay link works in the demo');

    const customers = listCustomers(db, shop.id);
    assert.equal(customers.length, 6);
    for (const c of customers) {
      assert.equal(getBalancePaise(db, c.id), EXPECTED[c.name], `balance for ${c.name}`);
      assert.ok(c.phone, `${c.name} has a mobile number (the app needs one to tell people apart)`);
    }
    // The shop total is what "yaaru romba baaki?" answers with.
    assert.equal(Object.values(EXPECTED).reduce((a, b) => a + b, 0), 132000);
  } finally { db.close(); }
});

test('the demo has history, not just balances: entries are spread over recent weeks', () => {
  const db = openDb(':memory:');
  try {
    seedDemo(db);
    const rows = db.prepare('SELECT created_at FROM entries ORDER BY created_at').all() as Array<{ created_at: string }>;
    assert.equal(rows.length, 13);
    for (const r of rows) assert.ok(r.created_at, 'every entry has a timestamp');

    const days = (a: string) => (Date.now() - Date.parse(a)) / 86_400_000;
    const oldest = days(rows[0]!.created_at), newest = days(rows.at(-1)!.created_at);
    assert.ok(oldest > 15, `oldest entry should be weeks back, was ${oldest.toFixed(1)} days`);
    assert.ok(newest < 1, `newest entry should be today, was ${newest.toFixed(1)} days`);
  } finally { db.close(); }
});

test('a part payment is linked to the item it paid for, so the bill explains itself', () => {
  const db = openDb(':memory:');
  try {
    seedDemo(db);
    const shop = shopForToken(db, DEMO_TOKEN)!;
    const lakshmi = listCustomers(db, shop.id).find((c) => c.name === 'Lakshmi akka')!;
    const bill = getBill(db, shop.id, lakshmi.id);
    const rice = bill.lines.find((l) => l.kind === 'credit' && l.amount_paise === 50000);
    assert.ok(rice, 'the 500 rupee rice entry is on the bill');
    assert.equal(rice.paid_towards_paise, 25000, 'half of it is shown as paid, not just a loose payment');

    // And the payment itself points back at the rice, which is what the spoken answer reads out.
    const part = bill.lines.find((l) => l.kind === 'payment' && l.amount_paise === 25000);
    assert.equal(part?.applies_to?.id, rice.id);
  } finally { db.close(); }
});

test('seeding twice changes nothing — the free plan restarts the server constantly', () => {
  const db = openDb(':memory:');
  try {
    seedDemo(db);
    const before = db.prepare('SELECT COUNT(*) AS n FROM entries').get() as { n: number };
    assert.equal(seedDemo(db), DEMO_TOKEN, 'the second call still hands back the key');
    const after = db.prepare('SELECT COUNT(*) AS n FROM entries').get() as { n: number };
    assert.equal(after.n, before.n, 'no duplicate entries');
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM shops').get() as { n: number }).n, 1);
  } finally { db.close(); }
});

test('GET /api/demo offers the key only where a demo is seeded', async () => {
  // A real shopkeeper's own install: no demo, and the endpoint must not invent one.
  const plain = openDb(':memory:');
  const a = createServer((q, s) => void createApp({ db: plain, log: () => {} })(q, s));
  const A = await listen(a);
  assert.equal((await fetch(A + '/api/demo')).status, 404);

  // The public demo server.
  const db = openDb(':memory:');
  const token = seedDemo(db);
  const b = createServer((q, s) => void createApp({ db, demoToken: token, log: () => {} })(q, s));
  const B = await listen(b);
  const r = await fetch(B + '/api/demo');
  assert.equal(r.status, 200);
  assert.equal(((await r.json()) as any).token, DEMO_TOKEN);

  // That key really does open the shop, with customers already in it.
  const shop = await fetch(B + '/api/customers', { headers: { authorization: `Bearer ${DEMO_TOKEN}` } });
  assert.equal(shop.status, 200);
  assert.equal(((await shop.json()) as any).customers.length, 6);

  for (const s of [a, b]) await new Promise<void>((r2) => s.close(() => r2()));
  plain.close(); db.close();
});
