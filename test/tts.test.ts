// Server voice: /api/speak turns reply text into clear Tamil/English audio with Sarvam Bulbul (faked here).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server/app.ts';
import { sarvamSpeaker } from '../src/server/tts.ts';

const listen = async (s: Server) => {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};

const MP3 = Buffer.from('fake-mp3-bytes');
const calls: Array<{ key: string; body: any }> = [];
let reply: [number, unknown] = [200, { request_id: 'r1', audios: [MP3.toString('base64')] }];
const fake = createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  calls.push({ key: String(req.headers['api-subscription-key']), body: JSON.parse(raw) });
  res.writeHead(reply[0], { 'content-type': 'application/json' });
  res.end(JSON.stringify(reply[1]));
});

let app: Server, noVoice: Server;
let A = '', B = '', fakeUrl = '';
before(async () => {
  fakeUrl = await listen(fake);
  const speaker = sarvamSpeaker({ apiKey: 'sk_test', baseUrl: fakeUrl, log: () => {} });
  const a = createApp({ db: openDb(':memory:'), speaker, log: () => {} });
  const b = createApp({ db: openDb(':memory:'), log: () => {} });
  app = createServer((q, s) => void a(q, s));
  noVoice = createServer((q, s) => void b(q, s));
  A = await listen(app);
  B = await listen(noVoice);
});
after(async () => { for (const s of [fake, app, noVoice]) await new Promise<void>((r) => s.close(() => r())); });

async function token(base: string) {
  const r = await fetch(base + '/api/shops', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'S' }) });
  return ((await r.json()) as any).token as string;
}
const speak = (base: string, tok: string | null, body: unknown) => fetch(base + '/api/speak', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
  body: JSON.stringify(body),
});

test('reads Tamil text aloud with the Sarvam voice and caches repeats', async () => {
  const tok = await token(A);
  const shop = await (await fetch(A + '/api/shop', { headers: { authorization: `Bearer ${tok}` } })).json() as any;
  assert.equal(shop.features.serverVoice, true);

  calls.length = 0;
  const r = await speak(A, tok, { text: 'ரவி, அரிசி 80 ரூபாய் கடன். சரியா?', lang: 'ta' });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), MP3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].key, 'sk_test');
  assert.equal(calls[0].body.language_code, 'ta-IN');
  assert.equal(calls[0].body.model, 'bulbul:v4-flash');
  assert.equal(calls[0].body.speaker, 'vijay_ta_narration');
  assert.equal(calls[0].body.enable_preprocessing, true);
  assert.equal(calls[0].body.output_audio_codec, 'mp3');

  // same sentence again: from the cache, no second Sarvam call
  assert.equal((await speak(A, tok, { text: 'ரவி, அரிசி 80 ரூபாய் கடன். சரியா?', lang: 'ta' })).status, 200);
  assert.equal(calls.length, 1);
  // English uses en-IN
  await speak(A, tok, { text: 'Is this right?', lang: 'en' });
  assert.equal(calls[1].body.language_code, 'en-IN');
});

test('voice errors: login needed, bad input, Sarvam failure, not set up', async () => {
  assert.equal((await speak(A, null, { text: 'hi', lang: 'ta' })).status, 401);
  const tok = await token(A);
  assert.equal((await speak(A, tok, { text: '', lang: 'ta' })).status, 400);
  assert.equal((await speak(A, tok, { text: 'hi', lang: 'hi' })).status, 400);
  assert.equal((await speak(A, tok, { text: 'x'.repeat(1001), lang: 'ta' })).status, 400);

  reply = [403, { error: { code: 'invalid_api_key_error', message: 'bad key' } }];
  const r = await speak(A, tok, { text: 'a new sentence', lang: 'en' });
  assert.equal(r.status, 502);
  assert.equal(((await r.json()) as any).error.code, 'TTS_FAILED');
  reply = [200, { audios: [MP3.toString('base64')] }];

  const tb = await token(B);
  assert.equal((await speak(B, tb, { text: 'hi', lang: 'ta' })).status, 503);
  const shop = await (await fetch(B + '/api/shop', { headers: { authorization: `Bearer ${tb}` } })).json() as any;
  assert.equal(shop.features.serverVoice, false);
});

test('pages may play the voice audio (CSP allows blob: media)', async () => {
  const csp = (await fetch(A + '/')).headers.get('content-security-policy')!;
  assert.match(csp, /media-src 'self' blob:/);
});
