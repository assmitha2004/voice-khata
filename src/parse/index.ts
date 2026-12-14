import Anthropic from '@anthropic-ai/sdk';
import { buildDraft, type Draft } from './draft.ts';
import { ruleExtract } from './rules.ts';
import { claudeExtract, type ExtractUsage } from './claude.ts';
import { localExtract, type LocalModel } from './local.ts';
import { groqExtract, type GroqModel } from './groq.ts';
import type { NamedCustomer } from './names.ts';
import type { ExtractedFields } from './fields.ts';
import { moneyScan } from './phone.ts';

function isNotMoneyQuote(text: string, quote: string): boolean {
  const i = text.indexOf(quote.trim());
  if (i < 0) return false;
  const j = i + quote.trim().length;
  return moneyScan(text).excluded.some(([s, e]) => i >= s && j <= e + 1);
}

export type { Draft, IssueCode, CreditOption } from './draft.ts';
export type { ExtractedFields } from './fields.ts';
export { buildDraft, applyLedgerContext } from './draft.ts';
export { ruleExtract } from './rules.ts';
export { scanAmounts } from './numbers.ts';
export { matchCustomer } from './names.ts';
export { claudeExtract, MODEL, MODELS, type ExtractUsage } from './claude.ts';
export { localExtract, type LocalModel } from './local.ts';
export { groqExtract, listGroqModels, chooseModel, GROQ_CHAT_PREFERENCE, GROQ_STT_PREFERENCE, type GroqModel } from './groq.ts';

const MAX_TRANSCRIPT = 500;

/**
 * Speech transcript -> draft entry. Uses Claude when a client is given,
 * and falls back to the offline rules if Claude is unavailable or fails,
 * so the shopkeeper is never blocked.
 */
export async function draftFromSpeech(
  transcript: string,
  customers: NamedCustomer[],
  opts: {
    client?: Anthropic | null; model?: string;
    /** Free hosted model (Groq). Used when no Claude client is given. */
    groq?: GroqModel | null;
    /** Free local model (Ollama). Used when no Claude client and no Groq key. */
    local?: LocalModel | null;
    onAiError?: (err: unknown) => void; onUsage?: (u: ExtractUsage) => void;
    /** Plain entries the offline rules fully understand skip the AI (instant instead of seconds). Default true. */
    rulesFirst?: boolean;
  } = {},
): Promise<Draft> {
  const text = transcript.normalize('NFC').trim().slice(0, MAX_TRANSCRIPT);
  if ((opts.client || opts.groq || opts.local) && opts.rulesFirst !== false) {
    const quick = buildDraft({ transcript: text, fields: ruleExtract(text), customers, extractor: 'rules' });
    if (rulesAreSure(quick)) return quick;
  }
  if (opts.client) {
    try {
      const fields = fillGaps(await claudeExtract(opts.client, text, customers, { model: opts.model, onUsage: opts.onUsage }), text);
      return buildDraft({ transcript: text, fields, customers, extractor: 'claude' });
    } catch (err) {
      opts.onAiError?.(err);
    }
  }
  else if (opts.groq) {
    try {
      const fields = fillGaps(await groqExtract(opts.groq, text, customers, { onUsage: opts.onUsage }), text);
      return buildDraft({ transcript: text, fields, customers, extractor: 'groq' });
    } catch (err) {
      opts.onAiError?.(err);
    }
  }
  else if (opts.local) {
    try {
      const fields = fillGaps(await localExtract(opts.local, text, customers, { onUsage: opts.onUsage }), text);
      return buildDraft({ transcript: text, fields, customers, extractor: 'local' });
    } catch (err) {
      opts.onAiError?.(err);
    }
  }
  return buildDraft({ transcript: text, fields: ruleExtract(text), customers, extractor: 'rules' });
}

/**
 * The rules alone are trusted only for the plainest case: an entry naming exactly one known customer and
 * exactly one amount, with nothing at all flagged (no second number, no doubt about the name, credit vs
 * payment agreeing with the words). Anything else — questions, fractions, "paid everything", two numbers —
 * goes to the AI. The shopkeeper still confirms every entry.
 */
function rulesAreSure(d: Draft): boolean {
  return d.intent === 'entry' && d.customer.match !== null && d.customer.candidates.length === 0
    && d.amountPaise !== null && d.amountOptions.length === 1 && d.issues.length === 0
    && !d.portion && !d.wholeBalance;
}

/**
 * Where the AI left a gap the offline rules can fill from the speech itself, fill it:
 * e.g. a small model putting "40" into the item and no amount. Rules only quote the transcript,
 * so this adds nothing that wasn't said; buildDraft() checks it like any other quote.
 */
function fillGaps(ai: ExtractedFields, text: string): ExtractedFields {
  if (ai.intent === 'question') {
    // The AI said "a question" but not which: the offline rules may recognise it ("kadaisiya eppo kuduthaaru").
    const r = ruleExtract(text);
    if ((!ai.ask || ai.ask === 'balance') && r.intent === 'question' && r.ask && r.ask !== 'balance') {
      return { ...ai, ask: r.ask, period: ai.period ?? r.period ?? null, item: ai.item ?? r.item, ...(r.customer_name ? {} : { customer_name: null, customer_id: null, candidate_ids: [] }) };
    }
    return ai;
  }
  if (ai.intent !== 'entry') return ai;
  const r = ruleExtract(text);
  if (r.intent !== 'entry') return ai;
  const out = { ...ai };
  // The AI took a mobile number (or "2nd") for the amount: use the money the rules found.
  if (out.amount_text && isNotMoneyQuote(text, out.amount_text)) out.amount_text = null;
  if (!out.amount_text && r.amount_text) {
    out.amount_text = r.amount_text;
    if (out.item) { const rest = out.item.replace(r.amount_text, '').replace(/\s+/g, ' ').trim(); out.item = rest || null; }
  }
  if (!out.portion_text && r.portion_text && out.kind === 'payment') out.portion_text = r.portion_text;
  if (!out.whole_balance && r.whole_balance) { out.whole_balance = true; out.kind = 'payment'; }
  return out;
}
