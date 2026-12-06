import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server/app.ts';
import { rupeesToPaise as serverParse } from '../src/money.ts';
import { rupeesToPaise, paiseToInput, formatPaise, niceName, yesNo } from '../public/lib.js';

test('browser rupee parser agrees with the server parser', () => {
  for (const s of ['250', '250.5', '250.05', '1,250', '₹40', '0.10', '19.99', '1000000']) {
    assert.equal(rupeesToPaise(s), serverParse(s), s);
  }
  for (const bad of ['', 'abc', '-5', '0', '1.234', '1e3', '.5', '1000000.01']) {
    assert.equal(rupeesToPaise(bad), null, bad);
  }
});

test('browser formatting helpers', () => {
  assert.equal(paiseToInput(25000), '250');
  assert.equal(paiseToInput(25005), '250.05');
  assert.equal(formatPaise(12500050), '₹1,25,000.50');
  assert.equal(niceName('  ravi   anna '), 'Ravi Anna');
  assert.equal(niceName('ரவி அண்ணா'), 'ரவி அண்ணா');
});

test('hands-free answer: sari saves, venda cancels, anything unclear is neither', () => {
  for (const y of ['sari', 'Sari.', 'seri anna', 'சரி', 'சரிங்க', 'ok', 'Okay', 'yes', 'aama', 'ஆமா', 'podu', 'போடுங்க', 'sorry']) {
    assert.equal(yesNo(y), 'yes', y);
  }
  for (const n of ['venda', 'Vendaam', 'வேண்டாம்', 'வேணாம்', 'illa', 'இல்லை', 'no', 'cancel', 'vendor', 'thappu']) {
    assert.equal(yesNo(n), 'no', n);
  }
  // a "no" anywhere wins, so a doubtful answer never saves
  for (const n of ['sari illa', 'சரி இல்ல', 'ok no', 'illa sari illa']) assert.equal(yesNo(n), 'no', n);
  for (const x of ['', '   ', 'Ravi 50 rupees', 'hmm', 'sarita', 'nothing', 'okra']) {
    assert.equal(yesNo(x), null, x);
  }
});

let server: Server, base: string;
before(async () => {
  const app = createApp({ db: openDb(':memory:'), log: () => {} });
  server = createServer((req, res) => void app(req, res));
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((r) => server.close(() => r())));

test('serves the app with strict security headers', async () => {
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type')!, /text\/html/);
  assert.match(res.headers.get('content-security-policy')!, /script-src 'self'/);
  assert.match(res.headers.get('permissions-policy')!, /microphone=\(self\)/);
  assert.match(await res.text(), /<script type="module" src="\/app.js">/);
  for (const p of ['/app.js', '/lib.js', '/recorder.js', '/i18n.js', '/style.css', '/manifest.webmanifest', '/icon.svg']) {
    assert.equal((await fetch(base + p)).status, 200, p);
  }
});

test('no files outside the whitelist are served', async () => {
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/public/app.js', '/khata.db', '/src/db.ts']) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
});
