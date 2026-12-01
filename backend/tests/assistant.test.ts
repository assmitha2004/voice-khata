import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { pool } from '../src/db/pool.js';
import { understandByRules } from '../src/modules/assistant/rules.js';
import { app, key, newCustomer, newShop } from './helpers.js';

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GROQ_API_KEY;
  delete process.env.SARVAM_API_KEY;
});

describe('rule-based understanding (fallback)', () => {
  const cases: [string, object][] = [
    ['Ravi 250 rice oil', { intent: 'add_entry', entry_type: 'CREDIT', customer_name: 'Ravi', amount_rupees: 250, items: ['rice', 'oil'] }],
    ['Ravi anna ku 250 rupees, rice and oil', { intent: 'add_entry', entry_type: 'CREDIT', customer_name: 'Ravi anna', amount_rupees: 250, items: ['rice', 'oil'] }],
    ['raviku 1,250.50 sugar', { intent: 'add_entry', entry_type: 'CREDIT', customer_name: 'ravi', amount_rupees: 1250.5 }],
    ['Lakshmi paid 500', { intent: 'add_entry', entry_type: 'PAYMENT', customer_name: 'Lakshmi', amount_rupees: 500, items: [] }],
    ['Selvam 500 kuduthaan', { intent: 'add_entry', entry_type: 'PAYMENT', customer_name: 'Selvam', amount_rupees: 500 }],
    ['Murugan bro 300 GPay pannitaan', { intent: 'add_entry', entry_type: 'PAYMENT', customer_name: 'Murugan bro', amount_rupees: 300 }],
    ['Ravi balance evlo?', { intent: 'ask', question: 'balance', customer_name: 'Ravi' }],
    ['Ravi paid pannitaana?', { intent: 'ask', question: 'has_paid', customer_name: 'Ravi' }],
    ['Lakshmi last eppo pay pannanga?', { intent: 'ask', question: 'last_payment', customer_name: 'Lakshmi' }],
    ['yaar yaar pay pannala', { intent: 'ask', question: 'who_owes' }],
    ['inniki evlo collect aachu', { intent: 'ask', question: 'today_summary' }],
    ['10 naal mela pending yaar', { intent: 'ask', question: 'pending_over_days', days: 10 }],
    ['hello there', { intent: 'unknown' }],
  ];
  it.each(cases)('%s', (said, expected) => {
    expect(understandByRules(said)).toMatchObject(expected);
  });
});

describe('assistant: typed text, no AI keys (rules)', () => {
  it('drafts an entry and matches the customer, saving nothing yet', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s, 'Ravi');
    const r = await s.post('/api/assistant/text', { text: 'Ravi anna ku 250 rice oil' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ understoodBy: 'rules', kind: 'entry_draft', draft: { type: 'CREDIT', amountPaise: 25000, items: ['rice', 'oil'] }, match: { kind: 'exact', customer: { id: ravi.id } } });
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM entries WHERE customer_id = $1', [ravi.id]);
    expect(rows[0].n).toBe(0);
  });

  it('answers questions from the database', async () => {
    const s = await newShop();
    const ravi = await newCustomer(s, 'Ravi');
    const lakshmi = await newCustomer(s, 'Lakshmi');
    await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '250', idempotencyKey: key() });
    await s.post('/api/entries', { customerId: lakshmi.id, type: 'CREDIT', amount: '500', idempotencyKey: key() });
    await s.post('/api/entries', { customerId: lakshmi.id, type: 'PAYMENT', amount: '500', idempotencyKey: key() });

    const no = await s.post('/api/assistant/text', { text: 'Ravi paid pannitaana?' });
    expect(no.body.answer).toMatchObject({ question: 'has_paid', yes: false, en: 'No. Ravi still owes ₹250.' });
    expect(no.body.answer.ta).toContain('250 ரூபாய்');
    const yes = await s.post('/api/assistant/text', { text: 'Lakshmi paid pannitaangala?' });
    expect(yes.body.answer).toMatchObject({ yes: true });
    expect(yes.body.answer.en).toMatch(/^Yes\. Lakshmi has no balance due\. Last payment: ₹500/);
    const who = await s.post('/api/assistant/text', { text: 'yaar yaar pay pannala' });
    expect(who.body.answer.en).toBe('1 customer owes you ₹250: Ravi ₹250.');
    const today = await s.post('/api/assistant/text', { text: 'inniki evlo collect aachu' });
    expect(today.body.answer.en).toBe('Today you collected ₹500 and gave ₹750 on credit.');
  });

  it('asks which one when two customers share a name, then answers for the picked one', async () => {
    const s = await newShop();
    const a = await newCustomer(s, 'Ravi', 'Gandhi Street');
    await newCustomer(s, 'Ravi', 'milkman');
    const r = await s.post('/api/assistant/text', { text: 'Ravi balance evlo?' });
    expect(r.body).toMatchObject({ kind: 'clarify', question: 'balance', match: { kind: 'ambiguous' }, en: 'Which Ravi?' });
    const picked = await s.post('/api/assistant/answer', { customerId: a.id, question: 'balance' });
    expect(picked.body.answer.en).toBe('Ravi has no balance due.');
  });
});

describe('assistant: AI path (Groq mocked)', () => {
  it('uses the AI’s JSON, retries once on invalid output, and falls back to rules on failure', async () => {
    process.env.GROQ_API_KEY = 'test';
    const s = await newShop();
    await newCustomer(s, 'Selvam');
    const replies = [
      { choices: [{ message: { content: '{"intent":"add_entry","entry_type":"PAYMENT"}' } }] }, // invalid: missing fields
      { choices: [{ message: { content: '{"intent":"add_entry","entry_type":"PAYMENT","customer_name":"Selvam","amount_rupees":200,"items":[]}' } }] },
    ];
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(replies.shift()), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const r = await s.post('/api/assistant/text', { text: 'Selvam irunooru kuduthaan' });
    expect(r.body).toMatchObject({ understoodBy: 'ai', kind: 'entry_draft', draft: { type: 'PAYMENT', amountPaise: 20000 }, match: { kind: 'exact' } });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    vi.stubGlobal('fetch', vi.fn(async () => new Response('rate limited', { status: 429 })));
    const fb = await s.post('/api/assistant/text', { text: 'Selvam 300 kuduthaan' });
    expect(fb.body).toMatchObject({ understoodBy: 'rules', draft: { type: 'PAYMENT', amountPaise: 30000 } });
    expect(fb.body.note).toMatch(/AI unavailable/);
  });

  it('voice: stores the clip, transcribes with Sarvam, falls back to Whisper, and the clip becomes proof', async () => {
    process.env.SARVAM_API_KEY = 'test';
    process.env.GROQ_API_KEY = 'test';
    const s = await newShop();
    const ravi = await newCustomer(s, 'Ravi');
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(new URL(url).host + new URL(url).pathname);
      if (url.includes('sarvam')) return new Response('down', { status: 500 });
      if (url.includes('audio/transcriptions')) return new Response(JSON.stringify({ text: 'Ravi 250 rice' }), { status: 200 });
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"intent":"add_entry","entry_type":"CREDIT","customer_name":"Ravi","amount_rupees":250,"items":["rice"]}' } }] }), { status: 200 });
    }));
    const audio = Buffer.from('fake-webm-audio');
    const r = await s.raw('/api/assistant/voice', 'audio/webm;codecs=opus', audio);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ transcript: 'Ravi 250 rice', sttProvider: 'groq-whisper', kind: 'entry_draft' });
    expect(calls).toEqual(['api.sarvam.ai/speech-to-text', 'api.groq.com/openai/v1/audio/transcriptions', 'api.groq.com/openai/v1/chat/completions']);
    vi.unstubAllGlobals();

    const saved = await s.post('/api/entries', { customerId: ravi.id, type: 'CREDIT', amount: '250', items: ['rice'], source: 'VOICE', transcript: r.body.transcript, voiceMediaId: r.body.voiceMediaId, idempotencyKey: key() });
    expect(saved.status).toBe(201);
    expect(saved.body.entry).toMatchObject({ source: 'VOICE', transcript: 'Ravi 250 rice', voiceMediaId: r.body.voiceMediaId });
    const clip = await s.get(`/api/media/${r.body.voiceMediaId}`);
    expect(clip.status).toBe(200);
    expect(clip.headers['content-type']).toBe('audio/webm');
    // The customer can play it from their link; another shop cannot.
    const pub = await request(app).get(`/api/public/c/${ravi.publicToken}/media/${r.body.voiceMediaId}`);
    expect(pub.status).toBe(200);
    const other = await newShop();
    expect((await other.get(`/api/media/${r.body.voiceMediaId}`)).status).toBe(404);
    const steal = await other.post('/api/entries', { customerId: (await newCustomer(other)).id, type: 'CREDIT', amount: '1', voiceMediaId: r.body.voiceMediaId, idempotencyKey: key() });
    expect(steal.status).toBe(400);
  });

  it('voice without any speech key says so clearly', async () => {
    const s = await newShop();
    const r = await s.raw('/api/assistant/voice', 'audio/webm', Buffer.from('x'));
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('STT_NOT_CONFIGURED');
  });
});
