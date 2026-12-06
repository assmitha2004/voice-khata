import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server/app.ts';
import { rupeesToPaise as serverParse } from '../src/money.ts';
import { rupeesToPaise, paiseToInput, formatPaise, niceName, yesNo, spokenDigits } from '../public/lib.js';
import { silenceDetector } from '../public/recorder.js';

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

test('recording stops by itself after speech and a short quiet, or when nobody speaks', () => {
  const rate = 16000, block = (amp: number) => Float32Array.from({ length: 1600 }, (_, i) => amp * Math.sin(i / 3)); // 100 ms
  const run = (amps: number[]) => { const d = silenceDetector({ rate, quietMs: 1200, waitMs: 6000 }); return amps.findIndex((a) => d(block(a))); };
  const quiet = (n: number) => Array(n).fill(0.003), talk = (n: number) => Array(n).fill(0.2);
  // background, 2 s speech, then quiet: stops 1.2 s after the speech ends
  assert.equal(run([...quiet(5), ...talk(20), ...quiet(30)]), 5 + 20 + 12 - 1);
  // a short pause between words does not stop it
  assert.equal(run([...quiet(5), ...talk(10), ...quiet(8), ...talk(10), ...quiet(30)]), 5 + 10 + 8 + 10 + 12 - 1);
  // talking from the very first moment still counts as speech
  assert.equal(run([...talk(15), ...quiet(30)]), 15 + 12 - 1);
  // nobody speaks: gives up after 6 s
  assert.equal(run(quiet(100)), 60 - 1);
  // a noisy shop (steady fan/traffic) is background, not speech
  assert.equal(run([...Array(10).fill(0.006), ...talk(10), ...Array(30).fill(0.006)]), 10 + 10 + 12 - 1);
});

test('phone numbers said in words become digits', () => {
  const cases: Array<[string, string]> = [
    ['9876543210.', '9876543210'],
    ['98765 43210', '9876543210'],
    ['nine eight seven six five four three two one zero', '9876543210'],
    ['Nine eight double four five, six seven triple zero', '9844567000'],
    ['ஒன்பது எட்டு ஏழு ஆறு ஐந்து நான்கு மூன்று இரண்டு ஒன்று பூஜ்ஜியம்', '9876543210'],
    ['நம்பர் 98765 நாலு மூணு ரெண்டு ஒண்ணு சைபர்', '9876543210'],
    ['onbathu ettu ezhu aaru anju naalu moonu rendu onnu poojyam', '9876543210'],
    ['டபுள் ஐந்து 3', '553'],
    ['his number is nine eight seven', '987'],
    ['no number here', ''],
  ];
  for (const [said, digits] of cases) assert.equal(spokenDigits(said), digits, said);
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
