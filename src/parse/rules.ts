// Offline, no-AI extractor. Used when there is no API key, the network is down,
// or the AI call fails. Handles the common "<name> ku <amount> <item>" pattern.

import { isCurrencyWord, type AmountMention } from './numbers.ts';
import { findHouseNumbers, moneyScan } from './address.ts';
import { PAYMENT_WORDS, mentionsPayment, looksLikeQuestion, looksLikeBill, findPortionWord, BILL_FILLER, type ExtractedFields } from './fields.ts';
import { HONORIFICS } from './phonetic.ts';
import { findWholeBalance, isSettleWord } from './settle.ts';
import { findAsk, isAskWord, SHOP_ASKS } from './asks.ts';
import { isKnownItem } from './items.ts';

const DATIVE_WORDS = new Set(['ku', 'kku', 'kitta', 'kitte', 'க்கு', 'கு', 'கிட்ட', 'கிட்டே']);
const DATIVE_SUFFIX_LATIN = /(kku|ku)$/i;
const DATIVE_SUFFIX_TAMIL = /(க்கு|கு)$/u;
const QUESTION_FILLER = new Set(['tharanum', 'tharanam', 'tharavendum', 'kudukkanum', 'kodukkanum', 'kudukanum', 'kodukanum', 'tharuvaanga', 'tharanuma', 'vendum', 'venum', 'தரணும்', 'தரவேண்டும்', 'கொடுக்கணும்', 'குடுக்கணும்', 'கொடுக்க', 'தர', 'வேண்டும்', 'should', 'has', 'to', 'give', 'did', 'has', 'have', 'is', 'does', 'how', 'much', 'what', 'when', 'show', 'check', 'tell', 'me', 'the', 'of', 'about', 'evlo', 'evalo', 'evvalavu', 'enna', 'balance', 'baaki', 'baki', 'bakki', 'pending', 'due', 'owe', 'owes', 'account', 'kanakku', 'yet', 'back', 'already', 'paid', 'pay', 'பாக்கி', 'எவ்வளவு', 'கணக்கு', 'என்ன']);
const FILLER = new Set(['udhaar', 'udhar', 'kadan', 'கடன்', 'ah', 'um', 'and', 'for', 'to', 'la', 'le']);

/**
 * Pick the money amount among the numbers spoken — conservatively:
 * a currency-marked number wins; otherwise the only number that isn't a quantity ("2 kg").
 * If that still leaves more than one, we return null and the shopkeeper picks.
 */
export function pickAmount(mentions: AmountMention[]): AmountMention | null {
  const marked = mentions.filter((m) => m.currencyMarked);
  if (marked.length === 1) return marked[0]!;
  const notQty = mentions.filter((m) => !m.unitFollows);
  return notQty.length === 1 ? notQty[0]! : null;
}

/** Place words that mark an address ("Gandhi street", "kovil pakkam", "காந்தி தெரு"). */
const PLACE = /^(street|st|theru|teru|road|rd|salai|nagar|colony|layout|cross|lane|kovil|koil|temple|market|veedhi|தெரு|சாலை|ரோடு|நகர்|காலனி|கோயில்|கோவில்|மார்க்கெட்|வீதி)(la|le|il|vil|ல|ில்|வில்)?$/iu;
const PLACE_TAIL = new Set(['pakkam', 'pakkathula', 'kitta', 'la', 'பக்கம்', 'பக்கத்துல']);

type Word = { text: string; start: number; end: number };

/** Offline guess at a spoken address: a run of place words plus the one word before it ("Gandhi street"). */
export function findAddress(words: Word[]): { text: string; start: number; end: number } | null {
  const i = words.findIndex((w) => PLACE.test(w.text));
  if (i < 0) return null;
  let j = i;
  while (j + 1 < words.length && (PLACE.test(words[j + 1]!.text) || PLACE_TAIL.has(words[j + 1]!.text.toLowerCase()))) j++;
  const prev = words[i - 1];
  // The word before is part of the address ("Gandhi street"), unless it's a kinship word ("Ravi anna street…") —
  // except the place "Anna nagar".
  const isPlaceName = !!prev && /^\p{L}/u.test(prev.text)
    && (!HONORIFICS.has(prev.text.toLowerCase()) || (/^(anna|அண்ணா)$/iu.test(prev.text) && /nagar|நகர்/iu.test(words[i]!.text)));
  const s = isPlaceName ? i - 1 : i;
  const start = words[s]!.start, end = words[j]!.end;
  return { text: words.slice(s, j + 1).map((w) => w.text).join(' ').replace(/(la|le|ல)$/u, '').trim(), start, end };
}

/**
 * The whole spoken address: street ("Gandhi street") plus a house number said with it
 * ("12 Gandhi street", "number 12", "Gandhi street 12-la") -> "12, Gandhi street".
 * Returns the parts of the transcript it covers, so they aren't taken as name, item or amount.
 */
export function findSpokenAddress(transcript: string, words: Word[]): { text: string; spans: Array<[number, number]> } | null {
  const street = findAddress(words);
  const houses = findHouseNumbers(transcript);
  // A house number belongs to the street when it is right next to it; one said with "number/no/எண்" counts anyway.
  const near = street
    ? houses.find((h) => (h.spanEnd <= street.start && street.start - h.spanEnd <= 3) || (h.spanStart >= street.end && h.spanStart - street.end <= 3))
    : undefined;
  const marked = houses.find((h) => h.spanStart !== h.start || h.spanEnd !== h.end);
  const house = near ?? marked;
  if (!street && !house) return null;
  const spans: Array<[number, number]> = [];
  if (street) spans.push([street.start, street.end]);
  if (house) spans.push([house.spanStart, house.spanEnd]);
  const text = house && street ? `${house.number}, ${street.text}` : house ? `No ${house.number}` : street!.text;
  return { text, spans };
}

export function ruleExtract(transcript: string): ExtractedFields {
  const hasAmount = moneyScan(transcript).amounts.length > 0;
  if (!hasAmount && looksLikeBill(transcript)) return { ...questionExtract(transcript, BILL_FILLER), intent: 'bill' };
  // A question from the menu ("kadaisiya eppo kuduthaaru", "yaaru romba baaki", "inniku evlo vasool").
  const asked = hasAmount ? null : findAsk(transcript);
  if (asked) {
    const q = questionExtract(transcript, new Set(), isAskWord);
    // "Ravi eppo paal vaanginaaru": the goods word is the item asked about, not part of the name.
    const nameWords = (q.customer_name ?? '').split(' ').filter(Boolean);
    const item = asked.ask === 'last_purchase' ? nameWords.filter((w) => isKnownItem(w)).join(' ') || null : null;
    const name = nameWords.filter((w) => !(item && isKnownItem(w))).join(' ') || null;
    // "Ravi kitta inniku evlo vandhuchu": a named customer makes a shop-wide question about them.
    const ask = asked.ask === 'collection' && name ? 'period' : asked.ask;
    if (SHOP_ASKS.has(ask)) return { ...q, customer_name: null, customer_address: null, ask, period: asked.period };
    return { ...q, customer_name: name, item, ask, period: asked.period };
  }
  const settle = findWholeBalance(transcript);
  // "Ravi kanakku settle pannitaar" has an account word but is a statement, not "how much is the balance?".
  if (looksLikeQuestion(transcript, hasAmount || !!settle)) return questionExtract(transcript);
  const all = [...transcript.matchAll(/[\p{L}\p{M}]+|\d+(?:[,.]\d+)*|₹/gu)].map((m) => ({ text: m[0], start: m.index!, end: m.index! + m[0].length }));
  const addr = findSpokenAddress(transcript, all);
  const inAddr = (w: Word) => !!addr?.spans.some(([s, e]) => w.start < e && s < w.end);
  const words = all.filter((w) => !inAddr(w));
  const portionWord = mentionsPayment(transcript) ? findPortionWord(transcript) : null;
  const { amounts, unclear } = moneyScan(transcript);
  const amount = pickAmount(amounts);
  // Unclear numbers ("two fifty") still mark where the name ends; they are never used as the amount.
  const inAnyAmount = (w: { start: number }) =>
    [...amounts, ...unclear].some((a) => w.start >= a.start && w.start < a.end);

  // Customer name: words before the dative marker ("ku"/"க்கு"), or before the first number.
  let customer: string | null = null;
  let nameEnd = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const lower = w.text.toLowerCase();
    const before = words.slice(0, i).map((x) => x.text);
    // "Ravi anna kanakku settle…": the account word ends the name (and "kanakku" is not "kana" + dative "kku").
    if (settle && isSettleWord(lower) && !HONORIFICS.has(lower)) {
      if (before.length) { customer = before.join(' '); nameEnd = words[i - 1]!.end; }
      break;
    }
    if (DATIVE_WORDS.has(lower) && before.length) { customer = before.join(' '); nameEnd = w.end; break; }
    if (/^\p{L}/u.test(w.text) && !inAnyAmount(w)) {
      const latin = /^[a-z]/i.test(w.text) && w.text.length > 3 && DATIVE_SUFFIX_LATIN.test(w.text);
      const tamil = !/^[a-z]/i.test(w.text) && [...w.text].length > 3 && DATIVE_SUFFIX_TAMIL.test(w.text);
      if (latin || tamil) {
        const stem = w.text.replace(latin ? DATIVE_SUFFIX_LATIN : DATIVE_SUFFIX_TAMIL, '');
        customer = [...before, stem].join(' ');
        nameEnd = w.end;
        break;
      }
    }
    if (inAnyAmount(w) || PAYMENT_WORDS.has(lower) || (settle && isSettleWord(lower))) {
      if (before.length) { customer = before.join(' '); nameEnd = words[i - 1]!.end; }
      break;
    }
  }

  // "Ravi anna arisi ku paadhi kuduthaar": with a fraction, the word before "ku" is the item, not the name.
  let itemFromName: string | null = null;
  if (portionWord && customer) {
    const parts = customer.split(' ');
    const last = parts.at(-1)!;
    if (parts.length >= 2 && !HONORIFICS.has(last.toLowerCase())) { itemFromName = last; customer = parts.slice(0, -1).join(' '); }
  }

  // Item: whatever is left that isn't the name, the chosen amount, currency or payment words.
  const itemWords = words.filter((w) =>
    w.text !== portionWord &&
    w.start >= nameEnd
    && !(amount && w.start >= amount.start && w.start < amount.end)
    && !unclear.some((u) => w.start >= u.start && w.start < u.end)
    && !isCurrencyWord(w.text) && w.text !== '₹'
    && !PAYMENT_WORDS.has(w.text.toLowerCase())
    && !DATIVE_WORDS.has(w.text.toLowerCase())
    && !FILLER.has(w.text.toLowerCase())
    && !(settle && (isSettleWord(w.text) || /^(pann|பண்ண|kudu|kodu|katt|கொடு|குடு|கட்டி)/iu.test(w.text))));

  const item = itemFromName ?? (itemWords.length ? itemWords.map((w) => w.text).join(' ') : null);
  return {
    intent: 'entry',
    customer_name: customer,
    customer_address: addr?.text ?? null,
    kind: mentionsPayment(transcript) || settle ? 'payment' : 'credit',
    amount_text: amount ? amount.text : null,
    item,
    portion_text: portionWord,
    whole_balance: !!settle,
  };
}

/** Verbs asked as questions: "kuduthaara", "kattinangala", "கொடுத்தாரா", "வந்துச்சா". */
const QUESTION_VERB = /^[a-z]{4,}(aara|aaraa|angala|aangala|ucha|uchaa)$|^\p{Script=Tamil}{3,}(ாரா|ாங்களா|ச்சா|ததா)$/u;

/** Question: the customer is whatever is left after removing question/balance/payment words. */
function questionExtract(transcript: string, extraFiller: ReadonlySet<string> = new Set(), skip: (w: string) => boolean = () => false): ExtractedFields {
  const all = [...transcript.matchAll(/[\p{L}\p{M}]+/gu)].map((m) => ({ text: m[0], start: m.index!, end: m.index! + m[0].length }));
  const addr = findSpokenAddress(transcript, all);
  const words = all.filter((w) => !addr?.spans.some(([s, e]) => w.start < e && s < w.end)).map((w) => w.text);
  const name = words
    .filter((w) => {
      const l = w.toLowerCase();
      return !QUESTION_FILLER.has(l) && !PAYMENT_WORDS.has(l) && !DATIVE_WORDS.has(l) && !FILLER.has(l) && !QUESTION_VERB.test(l) && !extraFiller.has(l) && !skip(w);
    })
    .map((w) => w.replace(/'s$/i, ''))
    .map((w) => (/^[a-z]{4,}/i.test(w) && DATIVE_SUFFIX_LATIN.test(w) ? w.replace(DATIVE_SUFFIX_LATIN, '') : w));
  return {
    intent: 'question', customer_name: name.length ? name.join(' ') : null, customer_address: addr?.text ?? null,
    kind: 'payment', amount_text: null, item: null, portion_text: null,
  };
}
