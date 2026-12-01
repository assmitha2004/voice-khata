/**
 * Money helpers. All amounts are integer paise; rupees only exist at the edges
 * (what a person types or reads).
 */

/** Largest single entry we accept: ₹10,00,000 (ten lakh). */
export const MAX_ENTRY_PAISE = 10_00_000 * 100;

/**
 * "250" -> 25000, "250.5" -> 25050, "₹1,250.75" -> 125075.
 * Returns null for anything that isn't a clean positive amount with at most
 * 2 decimal places. Parsed from the string, never via floating point.
 */
export function rupeesToPaise(input: string | number): number | null {
  const s = String(input).trim().replace(/^₹\s*/, '').replace(/,/g, '');
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const paise = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return paise > 0 ? paise : null;
}

/** 125075 -> "₹1,250.75", 25000 -> "₹250" (Indian digit grouping). */
export function formatRupees(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const p = abs % 100;
  const grouped = rupees.toLocaleString('en-IN');
  return `${sign}₹${grouped}${p ? `.${String(p).padStart(2, '0')}` : ''}`;
}

export type EntryType = 'CREDIT' | 'PAYMENT' | 'REVERSAL';

/** Signed effect of a CREDIT/PAYMENT on the balance. */
export function deltaFor(type: 'CREDIT' | 'PAYMENT', amountPaise: number): number {
  return type === 'CREDIT' ? amountPaise : -amountPaise;
}
