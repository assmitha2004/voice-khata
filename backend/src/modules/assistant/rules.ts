/**
 * Rule-based understanding: the fallback when the AI is unavailable, and a
 * free baseline. Handles the common shapes shopkeepers say, in English,
 * Tanglish (Tamil in Latin letters) and simple Tamil script:
 *   "Ravi 250 rice oil"            -> credit
 *   "Ravi anna ku 250 rupees"      -> credit
 *   "Lakshmi paid 500"             -> payment
 *   "Selvam 500 kuduthaan"         -> payment
 *   "Ravi balance evlo?"           -> question: balance
 *   "Ravi paid pannitaana?"        -> question: has_paid
 *   "yaar yaar pay pannala"        -> question: who_owes
 *   "inniki evlo collect aachu"    -> question: today_summary
 *   "10 naal mela pending yaar"    -> question: pending_over_days
 */
import type { Intent } from './intent.js';

const PAYMENT = /\b(paid|pay\s*pannitt?(?:aa?n|aa?nga|aa?r|aa?)|pay\s*pann(?:in)?(?:aa?n|aa?nga|aa?r)|kuduth(?:aa?n|aa?nga|aa?r|utt?aan|uttaanga|achu|aachu)|koduth(?:aa?n|aa?nga|aa?r|achu)|settle(?:d)?|received|got|vanthuchu|vandhuchu|gpay|phonepe|cash\s+(?:kuduth|vanth)|jama|kattinaan|kattinaanga|கொடுத்தா|கொடுத்தான்|கொடுத்தாங்க|பணம்\s*வந்தது|செலுத்தி)\w*/i;
const CREDIT_HINT = /\b(credit|kadan|kadana?m|udhaar|udhar|baaki\s+(?:ezhuthu|eluthu)|ezhuthu|eluthu|write|took|vaang(?:in|un)(?:aa?n|aa?nga|aa?r)|கடன்|எழுது)\b/i;
const QUESTION_MARK = /[?？]|\b(evlo|evvalavu|ethana|enna|yaar|yaaru|eppo|eppadi|how\s+much|who|when|did|has|have|is|any|pannitaana|pannittaana|pannaana|pannaangala|pannitaangala|kuduthaana|kuduthaangala|aa\s*$)\b|(?:aana|aangala|aaraa)\s*$|எவ்வளவு|யார்|எப்போ|எப்பொழுது/i;

const STOP = new Set([
  'rs', 'rs.', 'rupees', 'rupee', 'ruba', 'rubai', 'roobai', 'rupai', 'ரூபாய்', 'ku', 'kku', 'ukku', 'kitta', 'oda', 'udaya', 'udaiya',
  'and', 'um', 'also', 'then', 'for', 'of', 'the', 'a', 'to', 'from', 'today', 'inniki', 'innaikku', 'naalaikku', 'please', 'add', 'entry',
  'last', 'kadaisiya', 'eppo', 'when', 'credit', 'kadan', 'udhaar', 'paid', 'pay', 'payment', 'got', 'received', 'cash', 'gpay', 'balance', 'baaki', 'write', 'ezhuthu', 'eluthu',
]);

function amountIn(t: string): { value: number; index: number; length: number } | null {
  const m = /(?:₹|rs\.?\s*)?(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d{1,2}))?(?:\s*(?:rs|rupees?|ruba[iy]?|roobai|rupai|ரூபாய்)\b)?/i.exec(t);
  if (!m) return null;
  const value = Number(m[1].replace(/,/g, '')) + (m[2] ? Number(m[2].padEnd(2, '0')) / 100 : 0);
  return value > 0 ? { value, index: m.index, length: m[0].length } : null;
}

/** First name-like run of words: "Ravi anna ku 250" -> "Ravi anna". */
function nameIn(t: string): string | null {
  const words = t
    .replace(/[?？.,!]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    // "raviku" / "ravikku" / "ravikitta" -> "ravi"
    .map((w) => w.replace(/(?<=\p{L}{2,})(?:ukku|kku|ku|kitta|oda|udaya)$/u, ''));
  const out: string[] = [];
  for (const w of words) {
    const lw = w.toLowerCase();
    if (/\d/.test(w) || STOP.has(lw) || PAYMENT.test(w) || QUESTION_MARK.test(w)) {
      if (out.length) break;
      continue;
    }
    out.push(w);
    if (out.length === 3) break;
  }
  return out.length ? out.join(' ') : null;
}

function itemsAfter(t: string, from: number): string[] {
  return t.slice(from)
    .replace(/[?？.!]/g, ' ')
    .split(/,|\band\b|\bum\b|\s+/i)
    .map((x) => x.trim())
    .filter((x) => x && !STOP.has(x.toLowerCase()) && !PAYMENT.test(x) && !CREDIT_HINT.test(x) && !/^\d/.test(x))
    .slice(0, 10);
}

export function understandByRules(raw: string): Intent {
  const t = raw.trim().replace(/\s+/g, ' ');
  if (!t) return { intent: 'unknown' };
  const lower = t.toLowerCase();
  const amount = amountIn(t);
  const isQuestion = QUESTION_MARK.test(lower);

  // Questions that don't need a customer.
  if (isQuestion || !amount) {
    const days = /(\d{1,3})\s*(?:naal|naatkal|days?|நாள்)/i.exec(lower);
    if (days && /(pending|mela|meley|more than|over|above|baaki|மேல)/i.test(lower)) return { intent: 'ask', question: 'pending_over_days', days: Number(days[1]) };
    if (/(inniki|innaikku|today|இன்னைக்கு|இன்று)/i.test(lower) && /(collect|vasool|vanthuchu|vandhuchu|received|வசூல்|வந்தது)/i.test(lower)) return { intent: 'ask', question: 'today_summary' };
    if (/\b(yaar|yaaru|who|யார்)\b/i.test(lower) && /(pay\s*pannala|kudukkala|owe|pending|baaki|balance|kadan|paid|பாக்கி)/i.test(lower)) return { intent: 'ask', question: 'who_owes' };
  }

  if (isQuestion) {
    const name = nameIn(t);
    if (name) {
      if (/(last|kadaisiya|கடைசி)/i.test(lower) && /(eppo|when|எப்போ)/i.test(lower)) return { intent: 'ask', question: 'last_payment', customer_name: name };
      if (/(balance|evlo|evvalavu|how\s+much|baaki|owe|எவ்வளவு|பாக்கி)/i.test(lower)) return { intent: 'ask', question: 'balance', customer_name: name };
      if (PAYMENT.test(lower) || /\b(pay|paid)\b/i.test(lower)) return { intent: 'ask', question: 'has_paid', customer_name: name };
      return { intent: 'ask', question: 'balance', customer_name: name };
    }
    return { intent: 'unknown' };
  }

  if (!amount) return { intent: 'unknown' };
  const name = nameIn(t.slice(0, amount.index)) ?? nameIn(t.slice(amount.index + amount.length));
  if (!name) return { intent: 'unknown' };
  const type = PAYMENT.test(lower) && !CREDIT_HINT.test(lower) ? 'PAYMENT' : 'CREDIT';
  const items = type === 'CREDIT' ? itemsAfter(t, amount.index + amount.length).filter((w) => w.toLowerCase() !== name.toLowerCase()) : [];
  return { intent: 'add_entry', entry_type: type, customer_name: name, amount_rupees: Math.round(amount.value * 100) / 100, items };
}
