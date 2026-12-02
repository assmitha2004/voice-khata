// All money in Voice Khata is integer paise. Never floats, never rupees-as-number.

/** Upper bound for a single entry: ₹10,00,000 (10 lakh). Guards against mis-heard extra zeros. */
export const MAX_ENTRY_PAISE = 10_00_000 * 100;

export class MoneyError extends Error {
  readonly code = 'INVALID_AMOUNT';
}

/** True if `n` is a valid amount for one ledger entry. */
export function isValidEntryPaise(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= MAX_ENTRY_PAISE;
}

export function assertEntryPaise(n: unknown): number {
  if (!isValidEntryPaise(n)) {
    throw new MoneyError(`amount must be an integer number of paise between 1 and ${MAX_ENTRY_PAISE}, got ${String(n)}`);
  }
  return n;
}

/**
 * Parse a rupee string ("250", "250.5", "₹1,250.75", "Rs 40") into integer paise.
 * Done with string arithmetic so no binary floating point is ever involved.
 */
export function rupeesToPaise(input: string): number {
  const s = input
    .trim()
    .replace(/^(₹|rs\.?|inr)\s*/i, '')
    .replace(/,/g, '');
  const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new MoneyError(`not a valid rupee amount: "${input}"`);
  const paise = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return assertEntryPaise(paise);
}

/** Format paise for display, Indian digit grouping: 12500050 -> "₹1,25,000.50", 25000 -> "₹250". */
export function formatPaise(paise: number): string {
  if (!Number.isSafeInteger(paise)) throw new MoneyError(`not an integer paise value: ${paise}`);
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  const rupees = Math.trunc(abs / 100).toLocaleString('en-IN');
  const p = abs % 100;
  return `${sign}₹${rupees}${p === 0 ? '' : '.' + String(p).padStart(2, '0')}`;
}

/** Rupee string for UPI links ("250.00"), which require exactly two decimals. */
export function paiseToUpiAmount(paise: number): string {
  assertEntryPaise(paise);
  return `${Math.trunc(paise / 100)}.${String(paise % 100).padStart(2, '0')}`;
}
