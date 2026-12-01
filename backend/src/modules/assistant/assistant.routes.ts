/**
 * The shop's voice assistant.
 *
 *   POST /assistant/voice  (raw audio body, ≤ 30 s)  -> speech-to-text, then like /text
 *   POST /assistant/text   { text }                  -> what was meant + what to do
 *
 * For an entry it returns a DRAFT; nothing is saved until the shopkeeper taps ✓,
 * which calls POST /entries with the draft (plus the voice clip as proof).
 * For a question it returns the answer, computed from the database.
 */
import { Router, raw } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { badRequest, HttpError, parse } from '../../lib/http.js';
import { rupeesToPaise } from '../../lib/money.js';
import { displayName, matchCustomer } from '../../lib/names.js';
import { requireShop } from '../auth/auth.js';
import { customerJson, type CustomerRow } from '../customers/customers.routes.js';
import { MAX_MEDIA_BYTES, saveMedia } from '../media/media.js';
import { answerAboutCustomer, answerShopQuestion } from './answers.js';
import { AiUnavailable, speechToTextConfigured, transcribe, understand } from './providers.js';

async function interpret(shopId: string, text: string) {
  const { intent, by, note } = await understand(text);
  const base = { understoodBy: by, note: note ?? null };
  if (intent.intent === 'unknown') {
    return { ...base, kind: 'unknown' as const, en: "Sorry, I didn't understand. Try “Ravi 250 rice” or “Ravi balance?”", ta: 'மன்னிக்கவும், புரியவில்லை. “ரவி 250 அரிசி” அல்லது “ரவி பாக்கி எவ்வளவு?” என்று சொல்லுங்கள்.' };
  }

  const needsCustomer = intent.intent === 'add_entry' || ['balance', 'has_paid', 'last_payment'].includes(intent.question);
  if (intent.intent === 'ask' && !needsCustomer) {
    return { ...base, kind: 'answer' as const, answer: await answerShopQuestion(shopId, intent.question, intent.days) };
  }

  const said = intent.customer_name ?? '';
  const { rows } = await pool.query<CustomerRow>('SELECT * FROM customers WHERE shop_id = $1', [shopId]);
  const m = said ? matchCustomer(said, rows) : { kind: 'none' as const };
  const match = m.kind === 'exact' ? { kind: m.kind, customer: customerJson(m.customer) }
    : m.kind === 'none' ? { kind: m.kind }
    : { kind: m.kind, options: m.options.map(customerJson) };

  if (intent.intent === 'add_entry') {
    const amountPaise = rupeesToPaise(intent.amount_rupees.toFixed(2));
    if (!amountPaise) return { ...base, kind: 'unknown' as const, en: 'I could not read the amount. Please say it again.', ta: 'தொகை புரியவில்லை. மீண்டும் சொல்லுங்கள்.' };
    return {
      ...base,
      kind: 'entry_draft' as const,
      draft: { type: intent.entry_type, amountPaise, items: intent.items, customerName: displayName(said) },
      match,
    };
  }

  // A question about one customer.
  if (m.kind === 'exact') {
    return { ...base, kind: 'answer' as const, match, answer: await answerAboutCustomer(intent.question, m.customer) };
  }
  return {
    ...base,
    kind: 'clarify' as const,
    question: intent.question,
    match,
    en: m.kind === 'ambiguous' ? `Which ${said}?` : m.kind === 'suggest' ? `No customer called ${said}. Did you mean one of these?` : `No customer called ${said}.`,
    ta: m.kind === 'ambiguous' ? `எந்த ${said}?` : m.kind === 'suggest' ? `${said} என்று யாரும் இல்லை. இவர்களில் ஒருவரா?` : `${said} என்று யாரும் இல்லை.`,
  };
}

export const assistantRouter = Router();
assistantRouter.use(requireShop);

assistantRouter.get('/status', (_req, res) => {
  res.json({ speechToText: speechToTextConfigured(), ai: !!process.env.GROQ_API_KEY });
});

assistantRouter.post('/text', async (req, res) => {
  const { text } = parse(z.object({ text: z.string().trim().min(1).max(500) }), req.body);
  res.json({ transcript: text, ...(await interpret(req.shopId!, text)) });
});

/** Answers a customer-specific question once the shopkeeper picked which customer. */
assistantRouter.post('/answer', async (req, res) => {
  const b = parse(z.object({ customerId: z.string().uuid(), question: z.enum(['balance', 'has_paid', 'last_payment']) }), req.body);
  const { rows } = await pool.query<CustomerRow>('SELECT * FROM customers WHERE id = $1 AND shop_id = $2', [b.customerId, req.shopId]);
  if (!rows[0]) throw badRequest('Customer not found');
  res.json({ kind: 'answer', answer: await answerAboutCustomer(b.question, rows[0]) });
});

assistantRouter.post('/voice', raw({ type: 'audio/*', limit: MAX_MEDIA_BYTES }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('Send the recording as the request body');
  const mime = String(req.headers['content-type'] ?? 'audio/webm');
  if (!speechToTextConfigured()) {
    throw new HttpError(503, 'STT_NOT_CONFIGURED', 'Voice needs a speech-to-text key on the server (SARVAM_API_KEY or GROQ_API_KEY). You can type instead.');
  }
  // Keep the clip as proof; the entry links to it when confirmed. Unlinked clips
  // are removed by the retention job.
  const voiceMediaId = await saveMedia(pool, req.shopId!, 'VOICE', mime, req.body);
  let transcript;
  try {
    transcript = await transcribe(req.body, mime);
  } catch (e) {
    if (e instanceof AiUnavailable) throw new HttpError(503, 'STT_UNAVAILABLE', 'Could not hear that clearly right now. Please try again or type it.');
    throw e;
  }
  res.json({ transcript: transcript.text, sttProvider: transcript.provider, voiceMediaId, ...(await interpret(req.shopId!, transcript.text)) });
});
