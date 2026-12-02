// Addresses that tell people apart: house number + street ("12, Gandhi street", "12/3 காந்தி தெரு").
// Also keeps spoken house numbers out of the money: in "number 12 Gandhi street Ravi ku 200", 12 is not an amount.
import { scanAmounts, type AmountScan } from './numbers.ts';
import { idiomAmountSpan } from './settle.ts';

/** A house/door number: 12, 12A, 12/3, 12-B, 4/12A. */
const N = String.raw`\d{1,5}(?:\s*[a-zA-Z](?![a-zA-Z]))?(?:\s*[\/-]\s*\d{1,5}[a-zA-Z]?)?`;
/** Words that introduce a house number: "door no 12", "number 12", "வீட்டு எண் 12", "நம்பர் 12". */
const BEFORE = String.raw`(?:door\s*(?:no|number|num)|d\s*\.?\s*no|house\s*(?:no|number|num)|veettu\s*(?:number|nambar|en)|plot\s*(?:no)?|flat\s*(?:no)?|no|number|nambar|namber|nampar|nambaru|வீட்டு\s*(?:எண்|நம்பர்)|கதவு\s*எண்|வீடு\s*எண்|எண்|நம்பர்|நெம்பர்|நம்பர)`;
/** …or come after it: "12 number", "12-ஆம் நம்பர் வீடு", "12 aam number veedu". */
const AFTER = String.raw`(?:\s*-?\s*(?:aam|am|ஆம்|ம்))?\s*(?:number|nambar|namber|nampar|veedu|veetu|veettu|நம்பர்|எண்|வீடு|வீட்டு)`;
/** Place words a house number can come right before ("12 Gandhi street") or right after with "-la" ("Gandhi street 12-la"). */
const PLACE = String.raw`(?:street|st|theru|teru|road|rd|salai|nagar|colony|layout|cross|lane|veedhi|தெரு|சாலை|ரோடு|நகர்|காலனி|வீதி)`;

const PATTERNS: RegExp[] = [
  new RegExp(String.raw`(?<![\p{L}\p{M}\d₹])${BEFORE}\s*[.:#-]?\s*(${N})(?![\d\p{L}\p{M}])`, 'giu'),
  new RegExp(String.raw`(?<![\d₹.,])(${N})(?=${AFTER}(?![\p{L}\p{M}]))`, 'giu'),
  // "12 Gandhi street", "12, காந்தி தெரு" — one or two name words, then the place word
  new RegExp(String.raw`(?<![\d₹.,])(${N})(?![\p{L}\p{M}\d])(?=\s*,?\s*(?:[\p{L}\p{M}]+\s+){0,2}${PLACE}(?:la|le|il|ல|ில்)?(?![\p{L}\p{M}]))`, 'giu'),
  // "Gandhi street 12-la" / "காந்தி தெரு 12-ல"
  new RegExp(String.raw`(?<=${PLACE}\s*,?\s*)(${N})(?=\s*-?\s*(?:la|le|il|ல|ில்)(?![\p{L}\p{M}]))`, 'giu'),
];

export interface HouseNumber {
  number: string;
  /** Where the number itself is. */
  start: number; end: number;
  /** With its words around it ("door no 12", "12-ஆம் நம்பர்", "12-la"): none of these are the name or the item. */
  spanStart: number; spanEnd: number;
}

/** Spoken/typed house numbers, with where they sit in the text. */
export function findHouseNumbers(text: string): HouseNumber[] {
  const t = text.normalize('NFC');
  const out: HouseNumber[] = [];
  for (const re of PATTERNS) {
    re.lastIndex = 0;
    for (const m of t.matchAll(re)) {
      const raw = m[1]!;
      const start = m.index! + m[0].lastIndexOf(raw);
      const end = start + raw.length;
      // A currency word right after means money: "12 rupees Gandhi street" is not a door number.
      if (/^\s*(₹|rs\b|rupees?|rupa|ரூபாய்|ரூ)/iu.test(t.slice(end))) continue;
      if (out.some((h) => h.start < end && start < h.end)) continue;
      const pre = new RegExp(String.raw`(?:^|\s)(${BEFORE}\s*[.:#-]?\s*)$`, 'iu').exec(t.slice(0, start));
      const post = new RegExp(String.raw`^(?:${AFTER}|\s*-?\s*(?:la|le|il|ல|ில்))(?![\p{L}\p{M}])`, 'iu').exec(t.slice(end));
      out.push({ number: normalizeHouse(raw), start, end, spanStart: pre ? start - pre[1]!.length : start, spanEnd: post ? end + post[0].length : end });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

function normalizeHouse(raw: string): string {
  return raw.replace(/\s+/g, '').toUpperCase();
}

/** Amount scan with house numbers and the "oru paisa kooda baaki illa" idiom left out. */
export function moneyScan(transcript: string): AmountScan & { excluded: Array<[number, number]> } {
  const scan = scanAmounts(transcript);
  const excluded: Array<[number, number]> = findHouseNumbers(transcript).map((h) => [h.start, h.end]);
  const idiom = idiomAmountSpan(transcript);
  if (idiom) excluded.push(idiom);
  // "5th cross", "2nd street": street names, not money
  for (const m of transcript.normalize('NFC').matchAll(/(?<![\d.,])\d{1,3}\s*(?:st|nd|rd|th|aam|ஆம்|வது)(?![\p{L}\p{M}])/giu)) excluded.push([m.index!, m.index! + m[0].length]);
  const outside = (a: { start: number; end: number }) => !excluded.some(([s, e]) => a.start < e && s < a.end);
  return { ...scan, amounts: scan.amounts.filter(outside), unclear: scan.unclear.filter(outside), excluded };
}

// ---------- saved addresses ----------

export interface AddressParts { house: string | null; street: string }

/** "12, Gandhi street" -> { house: "12", street: "Gandhi street" }. */
export function splitAddress(address: string | null | undefined): AddressParts {
  const a = (address ?? '').normalize('NFC').trim();
  // Typed addresses: also a number at the very start or end ("12 Gandhi st", "Gandhi street 7").
  const edge = /(?:^\s*|\s)(\d{1,5}[a-zA-Z]?(?:\s*[\/-]\s*\d{1,5}[a-zA-Z]?)?)(?=\s*,|\s*$|\s+[\p{L}\p{M}])/u;
  const h = findHouseNumbers(a)[0] ?? (() => {
    const m = edge.exec(a);
    if (!m || /^(st|nd|rd|th)\b/i.test(a.slice(m.index + m[0].length).trim())) return null;
    const start = m.index + m[0].indexOf(m[1]!);
    return { number: normalizeHouse(m[1]!), start, end: start + m[1]!.length };
  })();
  if (!h) return { house: null, street: a };
  const before = a.slice(0, h.start).replace(new RegExp(String.raw`(?:^|\s)${BEFORE}\s*[.:#-]?\s*$`, 'iu'), ' ');
  const after = a.slice(h.end).replace(new RegExp('^' + AFTER, 'iu'), ' ');
  const street = (before + ' ' + after)
    .replace(/^[\s,.:#-]+|[\s,.:#-]+$/g, '').replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim();
  return { house: h.number, street };
}

/** The form a customer's address is saved in: "12, Gandhi street". */
export function joinAddress(house: string, street: string): string {
  return `${normalizeHouse(house.trim())}, ${street.trim().replace(/\s+/g, ' ')}`;
}

export type AddressProblem = 'house' | 'street';

/** A customer's address must have a house number and a street, so two people of the same name can be told apart. */
export function addressProblems(address: string | null | undefined): AddressProblem[] {
  const { house, street } = splitAddress(address);
  const problems: AddressProblem[] = [];
  if (!house) problems.push('house');
  if (!/[\p{L}\p{M}]{2,}/u.test(street)) problems.push('street');
  return problems;
}

// ---------- phone numbers ----------

/**
 * Indian mobile number, as saved: 10 digits starting 6-9 ("98765 43210", "+91 98765-43210", "098765 43210" -> "9876543210").
 * null if it isn't one.
 */
export function mobileNumber(raw: string | null | undefined): string | null {
  let d = (raw ?? '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

/** A 10-digit mobile number said or typed inside other text ("12 Gandhi street, 98765 43210"), with where it is. */
export function findMobile(text: string): { number: string; start: number; end: number } | null {
  for (const m of text.matchAll(/(?:\+?91[\s-]*|0)?[6-9](?:[\s-]*\d){9}(?!\d)/g)) {
    const n = mobileNumber(m[0]);
    if (n) return { number: n, start: m.index!, end: m.index! + m[0].length };
  }
  return null;
}
