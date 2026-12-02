// Daily backups are complete, checked and pruned; exports are the shop's own data only, Excel-safe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { backupNow, checkBackup, istDate, listBackups } from '../src/backup.ts';
import { createShop, addCustomer, recordEntry, reverseEntry } from '../src/ledger.ts';
import { createApp } from '../src/server/app.ts';

function seeded(path: string) {
  const db = openDb(path);
  const shop = createShop(db, { name: 'Kumar Stores' });
  const c = addCustomer(db, shop.id, { name: 'Ravi anna', address: '12, Gandhi street', phone: '9876543210' });
  recordEntry(db, { shopId: shop.id, customerId: c.id, kind: 'credit', amountPaise: 25000, note: 'அரிசி', source: 'voice', idempotencyKey: 'bk-test-0001' });
  return { db, shop, c };
}

test('backup: a checked, complete copy; one per day; old ones pruned', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vk-backup-'));
  try {
    const { db } = seeded(join(dir, 'live.db'));
    const out = join(dir, 'backups');
    const r = backupNow(db, out, { now: new Date('2026-12-02T10:00:00Z') });
    assert.equal(r.customers, 1);
    assert.equal(r.entries, 1);
    assert.deepEqual(checkBackup(r.file), { customers: 1, entries: 1 });
    assert.match(r.file, /khata-2026-12-02\.db$/);
    // Same day again: replaced, not duplicated.
    backupNow(db, out, { now: new Date('2026-12-02T15:00:00Z') });
    assert.equal(listBackups(out).length, 1);
    // Keep only the newest N days.
    for (let d = 3; d <= 9; d++) backupNow(db, out, { keep: 5, now: new Date(`2026-12-0${d}T10:00:00Z`) });
    assert.deepEqual(listBackups(out).map((b) => b.day), ['2026-12-09', '2026-12-08', '2026-12-07', '2026-12-06', '2026-12-05']);
    assert.ok(!readdirSync(out).some((f) => f.endsWith('.tmp')));
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('backup: a damaged file is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vk-backup-'));
  try {
    const bad = join(dir, 'bad.db');
    writeFileSync(bad, 'not a database');
    assert.throws(() => checkBackup(bad));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the shop day is India time', () => {
  assert.equal(istDate(new Date('2026-12-02T19:00:00Z')), '2026-12-03'); // 00:30 IST
  assert.equal(istDate(new Date('2026-12-02T18:00:00Z')), '2026-12-02');
});

test('exports: CSV for Excel (Tamil-safe, formula-safe) and a full JSON backup, only this shop', async () => {
  const db = openDb(':memory:');
  const shop = createShop(db, { name: 'Kumar Stores' });
  const other = createShop(db, { name: 'Other' });
  const c = addCustomer(db, shop.id, { name: '=HYPERLINK("x")', address: '12, Gandhi street', phone: '9876543210' });
  const o = addCustomer(db, other.id, { name: 'Secret', address: '1, X street', phone: '9000000000' });
  recordEntry(db, { shopId: shop.id, customerId: c.id, kind: 'credit', amountPaise: 25050, note: 'அரிசி, 5kg', source: 'voice', idempotencyKey: 'ex-test-0001' });
  const p = recordEntry(db, { shopId: shop.id, customerId: c.id, kind: 'payment', amountPaise: 10000, source: 'manual', idempotencyKey: 'ex-test-0002' });
  reverseEntry(db, { shopId: shop.id, entryId: p.entry.id, idempotencyKey: 'ex-test-0003' });
  recordEntry(db, { shopId: other.id, customerId: o.id, kind: 'credit', amountPaise: 999, source: 'manual', idempotencyKey: 'ex-test-0004' });

  const { createShopWithToken } = await import('../src/auth.ts');
  const tok = createShopWithToken(db, { name: 'Token shop' });
  // Use the HTTP API for the shop that has a token: give it data too.
  const handler = createApp({ db, log: () => {} });
  const srv = createServer((q, s) => void handler(q, s));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const A = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    const H = { authorization: `Bearer ${tok.token}`, 'content-type': 'application/json' };
    const cust = (await (await fetch(A + '/api/customers', { method: 'POST', headers: H, body: JSON.stringify({ name: '=HYPERLINK("x")', address: '12, Gandhi street', phone: '9876543210' }) })).json() as any).customer;
    await fetch(A + '/api/entries', { method: 'POST', headers: H, body: JSON.stringify({ customerId: cust.id, kind: 'credit', amountPaise: 25050, note: 'அரிசி, 5kg', source: 'voice', idempotencyKey: 'ex-http-0001' }) });

    const r = await fetch(A + '/api/export/entries.csv', { headers: H });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type')!, /text\/csv/);
    assert.match(r.headers.get('content-disposition')!, /attachment; filename="token-shop-entries-\d{4}-\d{2}-\d{2}\.csv"/);
    const bytes = new Uint8Array(await r.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'BOM so Excel reads Tamil');
    const text = new TextDecoder().decode(bytes);
    assert.ok(text.includes(`"'=HYPERLINK(""x"")"`), 'formula made plain text');
    assert.ok(text.includes('"அரிசி, 5kg"'));
    assert.ok(text.includes('250.50'));
    assert.ok(!text.includes('Secret'), 'never another shop');

    const cs = await (await fetch(A + '/api/export/customers.csv', { headers: H })).text();
    assert.match(cs, /12, Gandhi street"?,9876543210,250\.50,250\.50,0\.00/);

    const js = await (await fetch(A + '/api/export/backup.json', { headers: H })).json() as any;
    assert.equal(js.format, 'voice-khata-backup');
    assert.equal(js.customers.length, 1);
    assert.equal(js.entries.length, 1);
    assert.equal((await fetch(A + '/api/export/backup.json')).status, 401, 'needs the shop key');
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }

  // Undone entries cancel out in the customer totals (ledger-level check).
  const { customersCsv } = await import('../src/export.ts');
  assert.match(customersCsv(db, shop.id), /250\.50,250\.50,0\.00/);
});
