/**
 * The fixed format the extractor (AI or rules) fills. Note what is NOT here:
 * there is no numeric amount field. `amount_text` must be words copied from the
 * transcript; our own code turns those words into paise.
 */
import type { Ask, Period } from './asks.ts';

export interface ExtractedFields {
  /**
   * "entry" = record a credit/payment; "question" = asking about a customer's account;
   * "bill" = asking for the customer's bill to show or send.
   */
  intent: 'entry' | 'question' | 'bill';
  customer_name: string | null;
  /** AI only: the known customer's id when it is sure; checked again by our code. */
  customer_id?: number | null;
  /** AI only: known customers it could be, when it is not sure. */
  candidate_ids?: number[];
  kind: 'credit' | 'payment';
  amount_text: string | null;
  item: string | null;
  /** Fraction words for "paid half of the rice": "half", "paadhi", "பாதி". Copied from the speech; our code does the maths. */
  portion_text: string | null;
  /** The customer paid off EVERYTHING they owe ("full ah kuduthaar", "kanakku settle"). The amount comes from the ledger. */
  whole_balance?: boolean;
  /** For questions: which one, from the fixed menu in asks.ts (null/missing = the balance). */
  ask?: Ask | null;
  /** For "period" and "collection" questions: today / yesterday / this week / this month. */
  period?: Period | null;
}

/** Fractions people say about paying part of an earlier purchase. */
const PORTIONS: Record<string, [number, number]> = {
  half: [1, 2], paadhi: [1, 2], pathi: [1, 2], padhi: [1, 2], paathi: [1, 2], arai: [1, 2], 'பாதி': [1, 2], 'அரை': [1, 2],
  quarter: [1, 4], kaal: [1, 4], 'கால்': [1, 4], mukkaal: [3, 4], mukkal: [3, 4], 'முக்கால்': [3, 4],
  full: [1, 1], fully: [1, 1], muzhusa: [1, 1], muzhusaa: [1, 1], muzhusum: [1, 1], mulusa: [1, 1], 'முழுசா': [1, 1], 'முழுவதும்': [1, 1], 'முழுசும்': [1, 1],
};

/** "paadhi" -> 1/2. Null unless the text is (or contains) exactly one known fraction word. */
export function portionOf(text: string | null | undefined): { num: number; den: number } | null {
  if (!text) return null;
  const found = [...text.normalize('NFC').toLowerCase().matchAll(/[\p{L}\p{M}]+/gu)].map((m) => PORTIONS[m[0]]).filter(Boolean);
  if (found.length !== 1) return null;
  const [num, den] = found[0]!;
  return { num, den };
}

/** The first fraction word in the transcript, as spoken. */
export function findPortionWord(transcript: string): string | null {
  for (const m of transcript.matchAll(/[\p{L}\p{M}]+/gu)) if (PORTIONS[m[0].toLowerCase()]) return m[0];
  return null;
}

const BILL_WORDS = new Set(['bill', 'bil', 'receipt', 'statement', 'invoice', 'பில்', 'பில்லு', 'ரசீது']);
const SEND_WORDS = new Set(['send', 'anuppu', 'anupu', 'anuppunga', 'anuppi', 'anupunga', 'அனுப்பு', 'அனுப்புங்க', 'அனுப்பி']);
const ACCOUNT_WORDS = new Set(['kanakku', 'account', 'balance', 'கணக்கு', 'பாக்கி']);

/** "Ravi anna bill anuppu", "send Lakshmi akka's account", "ரவி அண்ணா கணக்கு அனுப்பு". */
export function looksLikeBill(transcript: string): boolean {
  const words = [...transcript.matchAll(/[\p{L}\p{M}]+/gu)].map((m) => m[0].toLowerCase());
  return words.some((w) => BILL_WORDS.has(w)) || (words.some((w) => SEND_WORDS.has(w)) && words.some((w) => ACCOUNT_WORDS.has(w)));
}
export const BILL_FILLER = new Set([...BILL_WORDS, ...SEND_WORDS, ...ACCOUNT_WORDS, 'the', 'his', 'her', 'to', 'of', 'please', 'konjam', 's']);

/** Words that mean the customer paid money back (vs. took goods on credit). */
export const PAYMENT_WORDS = new Set([
  'paid', 'pay', 'payment', 'gave', 'given', 'received', 'returned', 'jama', 'settled', 'upi', 'gpay', 'phonepe', 'paytm',
  'kuduthaar', 'kuduthar', 'kuduthan', 'kuduthanga', 'koduthaar', 'koduthar', 'koduthanga', 'kuduthu', 'kudutharu',
  'kattinaar', 'kattinar', 'kattinaanga', 'kattinanga', 'kattitaar', 'katti', 'varavu', 'vanthuchu', 'vandhuchu', 'vandhudhu',
  'கொடுத்தார்', 'கொடுத்தாங்க', 'கொடுத்தான்', 'குடுத்தார்', 'குடுத்தாங்க', 'குடுத்தான்', 'கட்டினார்', 'கட்டினாங்க',
  'கட்டிட்டார்', 'வரவு', 'வந்தது', 'வந்துச்சு', 'செலுத்தினார்', 'ஜமா',
]);

/**
 * Spelling variants speech-to-text produces for "gave" / "paid" ("kuduthaanga", "kodutthaar", "kattinaaru",
 * "கொடுத்தாரு"). Statements only: question forms ("kuduthaara", "கொடுத்தாரா") don't match.
 */
const PAYMENT_PATTERN = /^(?:k[ou]d[ou]?t?th?a+(?:r|ru|n|nga|ngo|nu)?|katt?ina+(?:r|ru|n|nga|ngo)?|(?:கொ|கு)டுத்தா(?:ர்|ரு|ங்க|ன்)|கட்டினா(?:ர்|ரு|ங்க|ன்))$/u;

/** A word saying the customer paid. */
export function isPaymentWord(word: string): boolean {
  const w = word.toLowerCase();
  return PAYMENT_WORDS.has(w) || PAYMENT_PATTERN.test(w);
}

export function mentionsPayment(transcript: string): boolean {
  for (const m of transcript.matchAll(/[\p{L}\p{M}]+/gu)) {
    if (isPaymentWord(m[0])) return true;
  }
  return false;
}

/** Question words that mark a question wherever they appear ("Ravi evlo baaki", "Ravi kuduthaara"). */
const QUESTION_WORDS = new Set([
  'evlo', 'evalo', 'evvalavu', 'yevlo', 'enna', 'ethana', 'ethanai', 'eppo', 'eppodhu',
  'kuduthaara', 'kuduthara', 'kuduthaaraa', 'kuduthangala', 'kuduthaangala', 'koduthaara', 'koduthara', 'koduthangala',
  'kattinaara', 'kattinara', 'kattinangala', 'kattitaara', 'vanthucha', 'vandhucha', 'vandhuchaa',
  'எவ்வளவு', 'எவ்ளோ', 'என்ன', 'எத்தனை', 'எப்போ', 'எப்போது',
  'கொடுத்தாரா', 'குடுத்தாரா', 'கொடுத்தாங்களா', 'குடுத்தாங்களா', 'கட்டினாரா', 'கட்டினாங்களா', 'வந்ததா', 'வந்துச்சா',
]);
/** English question openers; only count as the first word ("Did Ravi pay", not "Ravi has paid 200"). */
const QUESTION_OPENERS = new Set(['did', 'has', 'have', 'is', 'does', 'how', 'what', 'when', 'show', 'check', 'tell']);
/** Weak signals: a question only when no amount was spoken ("Ravi baaki" vs "Ravi baaki 250"). */
const BALANCE_WORDS = new Set([
  'tharanum', 'tharanam', 'tharavendum', 'kudukkanum', 'kodukkanum', 'kudukanum', 'kodukanum', 'tharuvaanga', 'tharanuma',
  'தரணும்', 'தரவேண்டும்', 'கொடுக்கணும்', 'குடுக்கணும்',
  'balance', 'baaki', 'baki', 'bakki', 'pending', 'due', 'owe', 'owes', 'account', 'kanakku', 'பாக்கி', 'கணக்கு', 'நிலுவை']);

/**
 * Offline guess: is the shopkeeper asking a question rather than recording an entry?
 * Errs towards "entry" only when an amount was spoken without any question marker.
 */
export function looksLikeQuestion(transcript: string, hasAmount: boolean): boolean {
  if (transcript.includes('?')) return true;
  const words = [...transcript.matchAll(/[\p{L}\p{M}]+/gu)].map((m) => m[0].toLowerCase());
  if (words.length && QUESTION_OPENERS.has(words[0]!)) return true;
  if (words.some((w) => QUESTION_WORDS.has(w))) return true;
  return !hasAmount && words.some((w) => BALANCE_WORDS.has(w));
}
