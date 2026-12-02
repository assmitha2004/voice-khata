import Anthropic from '@anthropic-ai/sdk';
import { buildDraft, type Draft } from './draft.ts';
import { ruleExtract } from './rules.ts';
import { claudeExtract, type ExtractUsage } from './claude.ts';
import { localExtract, type LocalModel } from './local.ts';
import type { NamedCustomer } from './names.ts';
import type { ExtractedFields } from './fields.ts';
import { moneyScan } from './address.ts';

function isHouseNumberQuote(text: string, quote: string): boolean {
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
    /** Free local model (Ollama). Used when no Claude client is given. */
    local?: LocalModel | null;
    onAiError?: (err: unknown) => void; onUsage?: (u: ExtractUsage) => void;
  } = {},
): Promise<Draft> {
  const text = transcript.normalize('NFC').trim().slice(0, MAX_TRANSCRIPT);
  if (opts.client) {
    try {
      const fields = fillGaps(await claudeExtract(opts.client, text, customers, { model: opts.model, onUsage: opts.onUsage }), text);
      return buildDraft({ transcript: text, fields, customers, extractor: 'claude' });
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
  // The AI took the house number for the amount ("12 Gandhi street Ravi 200"): use the money the rules found.
  if (out.amount_text && isHouseNumberQuote(text, out.amount_text)) out.amount_text = null;
  if (!out.amount_text && r.amount_text) {
    out.amount_text = r.amount_text;
    if (out.item) { const rest = out.item.replace(r.amount_text, '').replace(/\s+/g, ' ').trim(); out.item = rest || null; }
  }
  // The AI's address without the house number the rules heard: the rules' fuller one.
  if (r.customer_address && (!out.customer_address || (/\d/.test(r.customer_address) && !/\d/.test(out.customer_address)))) out.customer_address = r.customer_address;
  if (!out.portion_text && r.portion_text && out.kind === 'payment') out.portion_text = r.portion_text;
  if (!out.whole_balance && r.whole_balance) { out.whole_balance = true; out.kind = 'payment'; }
  return out;
}
