// Server speech-to-text: /api/transcribe forwards WAV to the IndicConformer service (faked here).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server/app.ts';
import { encodeWav, downsample } from '../public/recorder.js';

const listen = async (s: Server) => {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};

// Fake speech service: records what it got, answers like stt/server.py.
const received: Array<{ url: string; type: string; bytes: number }> = [];
let fakeReply: [number, unknown] = [200, { text: 'ரவி அண்ணாக்கு இருநூற்று ஐம்பது' }];
const fake = createServer(async (req, res) => {
  let bytes = 0;
  for await (const c of req) bytes += (c as Buffer).length;
  received.push({ url: req.url!, type: req.headers['content-type'] ?? '', bytes });
  res.writeHead(fakeReply[0], { 'content-type': 'application/json' });
  res.end(JSON.stringify(fakeReply[1]));
});

let withStt: Server, withoutStt: Server;
let A = '', B = '', fakeUrl = '';

before(async () => {
  fakeUrl = await listen(fake);
  const appA = createApp({ db: openDb(':memory:'), sttUrl: fakeUrl, log: () => {} });
  const appB = createApp({ db: openDb(':memory:'), log: () => {} });
  withStt = createServer((q, s) => void appA(q, s));
  withoutStt = createServer((q, s) => void appB(q, s));
  A = await listen(withStt);
  B = await listen(withoutStt);
});
after(async () => {
  for (const s of [fake, withStt, withoutStt]) await new Promise<void>((r) => s.close(() => r()));
});

async function token(base: string) {
  const r = await fetch(base + '/api/shops', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'S' }) });
  return ((await r.json()) as any).token as string;
}
const wav = () => encodeWav(new Float32Array(16000).map((_, i) => Math.sin(i / 10) * 0.3), 16000);
const post = (base: string, tok: string, body: Blob | string, type = 'audio/wav') =>
  fetch(base + '/api/transcribe', { method: 'POST', body, headers: { 'content-type': type, authorization: `Bearer ${tok}` } });

test('shop tells the app whether server speech is available', async () => {
  for (const [base, expected] of [[A, true], [B, false]] as const) {
    const tok = await token(base);
    const r = await fetch(base + '/api/shop', { headers: { authorization: `Bearer ${tok}` } });
    assert.equal(((await r.json()) as any).features.serverSpeech, expected);
  }
});

test('audio is forwarded as Tamil and the text comes back', async () => {
  const tok = await token(A);
  const r = await post(A, tok, wav());
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { transcript: 'ரவி அண்ணாக்கு இருநூற்று ஐம்பது' });
  const last = received.at(-1)!;
  assert.equal(last.url, '/transcribe?lang=ta');
  assert.equal(last.type, 'audio/wav');
  assert.equal(last.bytes, 44 + 16000 * 2);
});

test('transcribe: auth, content type, size and service errors', async () => {
  const tok = await token(A);
  assert.equal((await fetch(A + '/api/transcribe', { method: 'POST', body: wav(), headers: { 'content-type': 'audio/wav' } })).status, 401);
  assert.equal((await post(A, tok, '{}', 'application/json')).status, 415);
  assert.equal((await post(A, tok, new Blob([new Uint8Array(44 + 16000 * 2 * 31)]))).status, 413);
  assert.equal((await post(B, await token(B), wav())).status, 503);

  fakeReply = [400, { error: 'audio too short' }];
  assert.equal(((await (await post(A, tok, wav())).json()) as any).error.code, 'BAD_AUDIO');
  fakeReply = [500, { error: 'transcription failed' }];
  assert.equal((await post(A, tok, wav())).status, 502);
  fakeReply = [200, { text: 'ok' }];
});

test('recorder: WAV header and downsampling', async () => {
  const bytes = new DataView(await encodeWav(new Float32Array([0, 1, -1]), 16000).arrayBuffer());
  const tag = (o: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => bytes.getUint8(o + i)));
  assert.equal(tag(0), 'RIFF'); assert.equal(tag(8), 'WAVE'); assert.equal(tag(36), 'data');
  assert.equal(bytes.getUint32(24, true), 16000);
  assert.equal(bytes.getUint16(22, true), 1);
  assert.deepEqual([bytes.getInt16(44, true), bytes.getInt16(46, true), bytes.getInt16(48, true)], [0, 32767, -32768]);
  const d = downsample(new Float32Array(48000).fill(0.5), 48000, 16000);
  assert.equal(d.length, 16000);
  assert.ok(Math.abs(d[100]! - 0.5) < 1e-6);
});
