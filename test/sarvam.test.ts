// Sarvam speech-to-text: /api/transcribe sends WAV to Sarvam's API (faked here) with customer names as key terms.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server/app.ts';
import { sarvamTranscriber } from '../src/server/stt.ts';
import { encodeWav } from '../public/recorder.js';

const listen = async (s: Server) => {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};

interface Got { path: string; key: string; fields: Record<string, string>; fileType: string; fileBytes: number; fileName: string }
const got: Got[] = [];
let reply: [number, unknown] = [200, { request_id: 'r1', transcript: 'Ravi அண்ணாக்கு 250 அரிசி', language_code: 'ta-IN' }];

// Fake Sarvam: parses the multipart body the way the real API would.
const fake = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const form = await new Request('http://x' + req.url, { method: 'POST', headers: req.headers as HeadersInit, body: Buffer.concat(chunks) }).formData();
  const fields: Record<string, string> = {};
  let fileType = '', fileBytes = 0, fileName = '';
  for (const [k, v] of form) {
    if (typeof v === 'string') fields[k] = v;
    else { fileType = v.type; fileBytes = v.size; fileName = v.name; }
  }
  got.push({ path: req.url!, key: String(req.headers['api-subscription-key'] ?? ''), fields, fileType, fileBytes, fileName });
  res.writeHead(reply[0], { 'content-type': 'application/json' });
  res.end(JSON.stringify(reply[1]));
});

let app: Server;
let A = '', fakeUrl = '';
const logs: string[] = [];

before(async () => {
  fakeUrl = await listen(fake);
  const transcriber = sarvamTranscriber({ apiKey: 'sk_test', baseUrl: fakeUrl, log: (m) => logs.push(m) });
  const handler = createApp({ db: openDb(':memory:'), transcriber, log: () => {} });
  app = createServer((q, s) => void handler(q, s));
  A = await listen(app);
});
after(async () => {
  for (const s of [fake, app]) await new Promise<void>((r) => s.close(() => r()));
});

const json = (tok: string | null, body?: unknown) => ({
  method: body === undefined ? 'GET' : 'POST',
  headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
async function shopWithCustomers(...names: string[]) {
  const tok = ((await (await fetch(A + '/api/shops', json(null, { name: 'S' }))).json()) as any).token as string;
  for (const [i, name] of names.entries()) await fetch(A + '/api/customers', json(tok, { name, phone: `98765000${String(i).padStart(2, '0')}` }));
  return tok;
}
const wav = () => encodeWav(new Float32Array(16000).map((_, i) => Math.sin(i / 10) * 0.3), 16000);
const transcribe = (tok: string) =>
  fetch(A + '/api/transcribe', { method: 'POST', body: wav(), headers: { 'content-type': 'audio/wav', authorization: `Bearer ${tok}` } });

test('server speech is reported as available', async () => {
  const tok = await shopWithCustomers();
  assert.equal(((await (await fetch(A + '/api/shop', json(tok))).json()) as any).features.serverSpeech, true);
});

test('sends the WAV to Sarvam as Tamil codemix with customer names as key terms', async () => {
  const tok = await shopWithCustomers('Ravi anna', 'லட்சுமி அக்கா');
  const r = await transcribe(tok);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { transcript: 'Ravi அண்ணாக்கு 250 அரிசி' });
  const g = got.at(-1)!;
  assert.equal(g.path, '/speech-to-text');
  assert.equal(g.key, 'sk_test');
  assert.equal(g.fields.model, 'saaras:v4');
  assert.equal(g.fields.mode, 'codemix');
  assert.equal(g.fields.language_code, 'ta-IN');
  assert.deepEqual(new Set(JSON.parse(g.fields.keyterms!)), new Set(['Ravi anna', 'லட்சுமி அக்கா']));
  assert.equal(g.fileType, 'audio/wav');
  assert.equal(g.fileName, 'speech.wav');
  assert.equal(g.fileBytes, 44 + 16000 * 2);
});

test('no key terms field when the shop has no customers', async () => {
  const tok = await shopWithCustomers();
  assert.equal((await transcribe(tok)).status, 200);
  assert.equal(got.at(-1)!.fields.keyterms, undefined);
});

test('Sarvam errors become app errors the phone understands', async () => {
  const tok = await shopWithCustomers();
  const cases: Array<[number, string, number, string]> = [
    [403, 'invalid_api_key_error', 503, 'STT_UNAVAILABLE'],   // app falls back to browser speech / typing
    [402, 'insufficient_quota_error', 503, 'STT_UNAVAILABLE'],
    [429, 'rate_limit_exceeded_error', 429, 'RATE_LIMITED'],
    [400, 'invalid_request_error', 400, 'BAD_AUDIO'],
    [500, 'internal_server_error', 502, 'STT_FAILED'],
  ];
  for (const [status, code, wantStatus, wantCode] of cases) {
    reply = [status, { error: { code, message: 'x', request_id: 'req-9' } }];
    const r = await transcribe(tok);
    assert.equal(r.status, wantStatus, code);
    assert.equal(((await r.json()) as any).error.code, wantCode, code);
  }
  assert.ok(logs.some((l) => l.includes('request_id=req-9')));
  assert.ok(logs.some((l) => l.includes('check SARVAM_API_KEY')));
  assert.ok(!logs.some((l) => l.includes('sk_test')), 'the API key is never logged');
  reply = [200, { transcript: 'ok' }];
});

test('Sarvam unreachable -> 503 so the phone falls back', async () => {
  const t = sarvamTranscriber({ apiKey: 'k', baseUrl: 'http://127.0.0.1:1' });
  await assert.rejects(t.transcribe(new Uint8Array(10), []), (e: any) => e.kind === 'unavailable');
});

test('key terms: de-duplicated, at most 50, over-long names skipped, only for saaras:v4', async () => {
  const names = [...Array.from({ length: 60 }, (_, i) => `Customer ${i}`), 'Customer 1', 'x'.repeat(65)];
  await sarvamTranscriber({ apiKey: 'k', baseUrl: fakeUrl }).transcribe(new Uint8Array(10), names);
  const terms = JSON.parse(got.at(-1)!.fields.keyterms!) as string[];
  assert.equal(terms.length, 50);
  assert.equal(new Set(terms).size, 50);
  assert.ok(terms.every((t) => t.length <= 64));

  await sarvamTranscriber({ apiKey: 'k', baseUrl: fakeUrl, model: 'saaras:v3', mode: 'translit' }).transcribe(new Uint8Array(10), names);
  assert.equal(got.at(-1)!.fields.keyterms, undefined);
  assert.equal(got.at(-1)!.fields.mode, 'translit');
});

test('silence is never sent to the speech service (it would invent a name)', async () => {
  const tok = await shopWithCustomers('Murugan');
  const before = got.length;
  for (const quiet of [new Float32Array(16000), new Float32Array(16000).map(() => (Math.random() - 0.5) * 0.004)]) {
    const r = await fetch(A + '/api/transcribe', { method: 'POST', body: encodeWav(quiet, 16000), headers: { 'content-type': 'audio/wav', authorization: `Bearer ${tok}` } });
    assert.equal(r.status, 400);
    assert.equal(((await r.json()) as any).error.code, 'BAD_AUDIO');
  }
  assert.equal(got.length, before, 'nothing reached Sarvam');
});

test('loudestRms finds a short loud word inside a quiet recording', async () => {
  const { loudestRms } = await import('../src/server/stt.ts');
  const s = new Float32Array(16000 * 3);
  for (let i = 16000; i < 16000 + 4000; i++) s[i] = Math.sin(i / 8) * 0.2; // 0.25 s "word" in 3 s of silence
  const bytes = new Uint8Array(await encodeWav(s, 16000).arrayBuffer());
  assert.ok(loudestRms(bytes) > 0.1);
  assert.equal(loudestRms(new Uint8Array(await encodeWav(new Float32Array(16000), 16000).arrayBuffer())), 0);
  assert.equal(loudestRms(new Uint8Array([1, 2, 3])), 0);
});
