// Customers are told apart by their mobile number: one number = one customer in a shop.
// Also keeps a spoken number out of the money: in "Ravi 98765 43210 200 arisi", only 200 is an amount.
import { scanAmounts, type AmountScan } from './numbers.ts';
import { idiomAmountSpan } from './settle.ts';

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

const MOBILE = /(?:\+?91[\s-]*|(?<!\d)0)?(?<!\d)[6-9](?:[\s-]*\d){9}(?!\d)/g;

/** Every mobile number said or typed inside other text ("Ravi 98765 43210 ku 200"), with where it is. */
export function findMobiles(text: string): Array<{ number: string; start: number; end: number }> {
  const out: Array<{ number: string; start: number; end: number }> = [];
  for (const m of text.matchAll(MOBILE)) {
    const n = mobileNumber(m[0]);
    if (n) out.push({ number: n, start: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

/** The first mobile number in the text, or null. */
export function findMobile(text: string): { number: string; start: number; end: number } | null {
  return findMobiles(text)[0] ?? null;
}

/** "9876543210" -> "98765 43210", the way people read it out. */
export function showMobile(n: string | null | undefined): string {
  return n && /^\d{10}$/.test(n) ? `${n.slice(0, 5)} ${n.slice(5)}` : (n ?? '');
}

/**
 * "Which Ravi?" answered with a number: the whole mobile number, or its last 4 or more digits ("3210").
 * Returns the customers whose number fits.
 */
export function pickByPhone<C extends { phone?: string | null }>(spoken: string, candidates: C[]): C[] {
  const full = findMobile(spoken)?.number;
  if (full) return candidates.filter((c) => c.phone === full);
  const digits = spoken.replace(/\D/g, '');
  if (digits.length < 4) return [];
  return candidates.filter((c) => !!c.phone && c.phone.endsWith(digits));
}

/** Amount scan with mobile numbers, ordinals and the "oru paisa kooda baaki illa" idiom left out. */
export function moneyScan(transcript: string): AmountScan & { excluded: Array<[number, number]> } {
  const scan = scanAmounts(transcript);
  const excluded: Array<[number, number]> = findMobiles(transcript).map((m) => [m.start, m.end]);
  const idiom = idiomAmountSpan(transcript);
  if (idiom) excluded.push(idiom);
  // "2nd", "5th", "3-ஆம்": counting words, not money
  for (const m of transcript.normalize('NFC').matchAll(/(?<![\d.,])\d{1,3}\s*(?:st|nd|rd|th|aam|ஆம்|வது)(?![\p{L}\p{M}])/giu)) excluded.push([m.index!, m.index! + m[0].length]);
  const outside = (a: { start: number; end: number }) => !excluded.some(([s, e]) => a.start < e && s < a.end);
  return { ...scan, amounts: scan.amounts.filter(outside), unclear: scan.unclear.filter(outside), excluded };
}
