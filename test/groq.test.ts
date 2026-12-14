// Groq (free hosted AI): Whisper speech-to-text and the JSON extractor behind drafts and replies.
// The real API is faked here; these tests pin the request shape, the error mapping, the fallbacks
// for models that reject strict JSON, and that a model still cannot invent an amount.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod/v4';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server/app.ts';
import { groqTranscriber } from '../src/server/stt.ts';
import { groqJson, groqExtract, listGroqModels, chooseModel, GROQ_CHAT_PREFERENCE } from '../src/parse/groq.ts';
import { encodeWav } from '../public/recorder.js';

const listen = async (s: Server) => {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};

interface Seen { path: string; auth: string; body: any; fields: Record<string, string>; fileBytes: number }
const seen: Seen[] = [];
/** Queue of replies the fake Groq returns, oldest first; the last one repeats. */
let replies: Array<[number, unknown]> = [];

const fake = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks);
  const entry: Seen = { path: req.url!, auth: String(req.headers.authorization ?? ''), body: null, fields: {}, fileBytes: 0 };

  if (String(req.headers['content-type'] ?? '').startsWith('multipart/')) {
    const form = await new Request('http://x' + req.url, { method: 'POST', headers: req.headers as HeadersInit, body: raw }).formData();
    for (const [k, v] of form) {
      if (typeof v === 'string') entry.fields[k] = v;
      else entry.fileBytes = v.size;
    }
  } else if (raw.length) {
    try { entry.body = JSON.parse(raw.toString()); } catch { entry.body = raw.toString(); }
  }
  seen.push(entry);

  if (req.url === '/models' || req.url?.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'whisper-large-v3' }, { id: 'openai/gpt-oss-20b' }] }));
    return;
  }
  const [status, payload] = replies.length > 1 ? replies.shift()! : (replies[0] ?? [200, {}]);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
});

let base = '';
const logs: string[] = [];
before(async () => { base = await listen(fake); });
after(async () => { await new Promise<void>((r) => fake.close(() => r())); });

const reset = (...r: Array<[number, unknown]>) => { seen.length = 0; logs.length = 0; replies = r; };
/** A Groq chat reply carrying `content` as the assistant message. */
const chat = (content: unknown): [number, unknown] =>
  [200, { choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) }, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 7 } }];

const wav = async () => new Uint8Array(await encodeWav(new Float32Array(16000).map((_, i) => Math.sin(i / 10) * 0.3), 16000).arrayBuffer()) as Uint8Array<ArrayBuffer>;
const stt = (over: Record<string, unknown> = {}) => groqTranscriber({ apiKey: 'gsk_test', baseUrl: base, log: (m) => logs.push(m), ...over });

// ---------- speech to text ----------

test('transcribe: sends WAV, model, Tamil and the shop names as a prompt', async () => {
  reset([200, { text: 'Ravi அண்ணாக்கு 250 அரிசி' }]);
  const text = await stt().transcribe(await wav(), ['Ravi anna', 'Lakshmi akka', '  ', 'Ravi anna']);
  assert.equal(text, 'Ravi அண்ணாக்கு 250 அரிசி');

  const s = seen[0]!;
  assert.match(s.path, /\/audio\/transcriptions$/);
  assert.equal(s.auth, 'Bearer gsk_test');
  assert.equal(s.fields.model, 'whisper-large-v3');
  assert.equal(s.fields.language, 'ta');
  assert.equal(s.fields.temperature, '0', 'temperature 0 so Whisper does not guess words into quiet patches');
  assert.ok(s.fileBytes > 1000, 'the audio itself was sent');
  // Names are deduplicated, blanks dropped, and passed as the prompt so spellings stay stable.
  assert.equal(s.fields.prompt, 'Shop customer names: Ravi anna, Lakshmi akka.');
});

test('transcribe: no names means no prompt field at all', async () => {
  reset([200, { text: 'ok' }]);
  await stt().transcribe(await wav(), []);
  assert.equal(seen[0]!.fields.prompt, undefined);
});

test('transcribe: GROQ_STT_MODEL and language can be overridden', async () => {
  reset([200, { text: 'ok' }]);
  await stt({ model: 'whisper-large-v3-turbo', language: 'en' }).transcribe(await wav(), []);
  assert.equal(seen[0]!.fields.model, 'whisper-large-v3-turbo');
  assert.equal(seen[0]!.fields.language, 'en');
});

test('transcribe: errors map to the right kind, and the key is never logged', async () => {
  const cases: Array<[number, unknown, string]> = [
    [401, { error: { message: 'Invalid API Key' } }, 'unavailable'],
    [404, { error: { message: 'model not found' } }, 'unavailable'],
    [429, { error: { message: 'rate limit' } }, 'rate_limited'],
    [400, { error: { message: 'bad audio' } }, 'bad_audio'],
    [500, { error: { message: 'boom' } }, 'failed'],
  ];
  const w = await wav();
  for (const [status, payload, kind] of cases) {
    reset([status, payload]);
    await assert.rejects(() => stt().transcribe(w, []), (e: any) => e.kind === kind, `status ${status} -> ${kind}`);
  }
  assert.ok(logs.length > 0, 'failures are logged for support');
  assert.ok(!logs.join('\n').includes('gsk_test'), 'the API key is never written to the log');
});

test('transcribe: a 401 says which environment variable to check', async () => {
  reset([401, { error: { message: 'Invalid API Key' } }]);
  const w = await wav();
  await assert.rejects(() => stt().transcribe(w, []));
  assert.ok(logs.some((l) => l.includes('GROQ_API_KEY')), logs.join('\n'));
});

// ---------- the JSON extractor ----------

const Tiny = z.object({ reply: z.string() });
const model = (over: Record<string, unknown> = {}) => ({ apiKey: 'gsk_test', model: 'openai/gpt-oss-120b', baseUrl: base, ...over });

test('groqJson: asks for strict json_schema and low reasoning effort first', async () => {
  reset(chat({ reply: 'hello' }));
  const { value, usage } = await groqJson(model(), 'sys', 'user', Tiny);
  assert.equal(value.reply, 'hello');
  assert.equal(usage.inputTokens, 11);
  assert.equal(usage.outputTokens, 7);

  const b = seen[0]!.body;
  assert.equal(b.model, 'openai/gpt-oss-120b');
  assert.equal(b.temperature, 0);
  assert.equal(b.reasoning_effort, 'low');
  assert.equal(b.response_format.type, 'json_schema');
  assert.equal(b.response_format.json_schema.strict, true);
});

test('groqJson: a model that rejects reasoning_effort is retried without it', async () => {
  reset([400, { error: { message: 'unknown parameter: reasoning_effort' } }], chat({ reply: 'ok' }));
  const { value } = await groqJson(model(), 'sys', 'user', Tiny);
  assert.equal(value.reply, 'ok');
  assert.equal(seen.length, 2);
  assert.equal(seen[1]!.body.reasoning_effort, undefined);
  assert.equal(seen[1]!.body.response_format.type, 'json_schema', 'still tries for a strict schema');
});

test('groqJson: a model with no strict schemas falls back to JSON mode with the schema in the prompt', async () => {
  reset([400, { error: { message: 'response_format json_schema is not supported' } }], chat({ reply: 'ok' }));
  const { value } = await groqJson(model(), 'sys', 'user', Tiny);
  assert.equal(value.reply, 'ok');
  assert.equal(seen[1]!.body.response_format.type, 'json_object');
  // The schema has to reach the model some other way, or it has no idea what shape to return.
  assert.match(seen[1]!.body.messages[0].content, /"reply"/);
});

test('groqJson: no reasoning_effort for models that are not gpt-oss', async () => {
  reset(chat({ reply: 'ok' }));
  await groqJson(model({ model: 'qwen/qwen3.8-27b' }), 'sys', 'user', Tiny);
  assert.equal(seen[0]!.body.reasoning_effort, undefined);
});

test('groqJson: bad key, missing model and rate limits each say what to do', async () => {
  for (const [status, hint] of [[401, /key is not valid/], [404, /GROQ_MODEL/], [429, /rate limited/]] as const) {
    reset([status, { error: { message: 'x' } }]);
    await assert.rejects(() => groqJson(model(), 's', 'u', Tiny), hint);
  }
});

test('groqJson: output that is not JSON, or the wrong shape, is rejected rather than guessed at', async () => {
  reset(chat('not json at all'));
  await assert.rejects(() => groqJson(model(), 's', 'u', Tiny), /not JSON/);

  reset(chat({ something_else: 1 }));
  await assert.rejects(() => groqJson(model(), 's', 'u', Tiny), /did not match the format/);

  reset([200, { choices: [{ message: { content: JSON.stringify({ reply: 'x' }) }, finish_reason: 'length' }] }]);
  await assert.rejects(() => groqJson(model(), 's', 'u', Tiny), /cut off/);
});

test('groqExtract: fills the shared field format and is given the customer list', async () => {
  reset(chat({
    intent: 'entry', customer_name: 'Ravi anna', customer_id: 7, candidate_ids: [], kind: 'credit',
    amount_text: '250', item: 'arisi', portion_text: null, whole_balance: false, ask: null, period: null,
  }));
  const fields = await groqExtract(model(), 'Ravi anna ku 250 arisi', [{ id: 7, name: 'Ravi anna', phone: '9876543210' }]);
  assert.equal(fields.amount_text, '250');
  assert.equal(fields.customer_id, 7);
  // The transcript is wrapped as data, and phone numbers are never sent to the model.
  const user = seen[0]!.body.messages[1].content;
  assert.match(user, /<transcript>Ravi anna ku 250 arisi<\/transcript>/);
  assert.match(user, /#7 \| Ravi anna/);
  assert.ok(!user.includes('9876543210'), 'phone numbers are never sent to the AI');
});

// ---------- choosing a model that Groq actually serves ----------

test('listGroqModels returns the ids Groq is serving, and [] when it cannot be asked', async () => {
  reset();
  assert.deepEqual(await listGroqModels({ apiKey: 'gsk_test', baseUrl: base }), ['whisper-large-v3', 'openai/gpt-oss-20b']);
  assert.deepEqual(await listGroqModels({ apiKey: 'gsk_test', baseUrl: 'http://127.0.0.1:1', timeoutMs: 300 }), []);
});

test('chooseModel takes the best model on offer, and never returns a retired id it was not offered', () => {
  assert.equal(chooseModel(['openai/gpt-oss-20b', 'openai/gpt-oss-120b'], GROQ_CHAT_PREFERENCE), 'openai/gpt-oss-120b');
  assert.equal(chooseModel(['openai/gpt-oss-20b'], GROQ_CHAT_PREFERENCE), 'openai/gpt-oss-20b');
  // Nothing recognised (or the list could not be fetched): fall back to the first preference.
  assert.equal(chooseModel([], GROQ_CHAT_PREFERENCE), GROQ_CHAT_PREFERENCE[0]);
});

// ---------- end to end through the app ----------

test('drafts: a Groq draft is checked like any other, and cannot invent an amount', async () => {
  const db = openDb(':memory:');
  const handler = createApp({ db, groqModel: model(), log: (m) => logs.push(m) });
  const app = createServer((q, s) => void handler(q, s));
  const A = await listen(app);
  const post = (tok: string | null, path: string, body: unknown) => fetch(A + path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body),
  });
  try {
    const tok = (await (await post(null, '/api/shops', { name: 'S' })).json() as any).token as string;
    await post(tok, '/api/customers', { name: 'Ravi anna', phone: '9876543210' });

    // Smart replies are on as soon as a Groq key is set.
    const shop = await (await fetch(A + '/api/shop', { headers: { authorization: `Bearer ${tok}` } })).json() as any;
    assert.equal(shop.features.smartReplies, true);

    // A sentence the offline rules cannot finish on their own, so it reaches Groq.
    reset(chat({
      intent: 'entry', customer_name: 'Ravi anna', customer_id: 1, candidate_ids: [], kind: 'payment',
      amount_text: 'half', item: 'arisi', portion_text: 'paadhi', whole_balance: false, ask: null, period: null,
    }));
    const d1 = await (await post(tok, '/api/drafts', { transcript: 'Ravi anna arisi ku paadhi kuduthaar' })).json() as any;
    assert.equal(d1.draft.extractor, 'groq');
    assert.equal(d1.draft.kind, 'payment');

    // The model quotes an amount nobody said: our checks must refuse it, not save ₹9,000.
    reset(chat({
      intent: 'entry', customer_name: 'Ravi anna', customer_id: 1, candidate_ids: [], kind: 'credit',
      amount_text: '9000', item: null, portion_text: null, whole_balance: false, ask: null, period: null,
    }));
    const d2 = await (await post(tok, '/api/drafts', { transcript: 'Ravi anna ku konjam arisi' })).json() as any;
    assert.notEqual(d2.draft.amountPaise, 900000, 'an amount that was never spoken is never accepted');
    assert.equal(d2.draft.ready, false);

    // Groq down: the shopkeeper still gets a draft from the offline rules.
    reset([500, { error: { message: 'boom' } }]);
    const d3 = await (await post(tok, '/api/drafts', { transcript: 'Ravi anna ku 250 arisi oru kilo' })).json() as any;
    assert.equal(d3.draft.extractor, 'rules');
    assert.equal(d3.draft.amountPaise, 25000);
  } finally {
    await new Promise<void>((r) => app.close(() => r()));
    db.close();
  }
});
