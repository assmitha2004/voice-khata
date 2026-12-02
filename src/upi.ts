// UPI deep link (NPCI "upi://pay" format) for the customer's Pay button.

const enc = (s: string) => encodeURIComponent(s); // %20, not "+": some UPI apps mis-read "+"

export function upiPayLink(args: { vpa: string; payeeName: string; amountPaise?: number; note?: string }): string {
  const parts = [`pa=${enc(args.vpa)}`, `pn=${enc(args.payeeName.slice(0, 50))}`];
  const p = args.amountPaise;
  if (p !== undefined && Number.isSafeInteger(p) && p > 0) {
    parts.push(`am=${Math.trunc(p / 100)}.${String(p % 100).padStart(2, '0')}`);
  }
  parts.push('cu=INR');
  if (args.note) parts.push(`tn=${enc(args.note.slice(0, 50))}`);
  return `upi://pay?${parts.join('&')}`;
}
