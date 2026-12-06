// Pure helpers shared by the shopkeeper and customer pages. No DOM here, so they can be unit-tested in Node.

/** "250" / "250.5" / "1,250" -> integer paise, or null if not a valid amount. String math only — no floats. */
export function rupeesToPaise(input) {
  const s = String(input ?? '').trim().replace(/^₹\s*/, '').replace(/,/g, '');
  const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const p = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return p > 0 && p <= 100000000 ? p : null;
}

/** Paise -> editable rupee text: 25000 -> "250", 25050 -> "250.50". */
export function paiseToInput(p) {
  return p % 100 === 0 ? String(p / 100) : `${Math.trunc(p / 100)}.${String(p % 100).padStart(2, '0')}`;
}

/** Paise -> display, Indian grouping: 12500050 -> "₹1,25,000.50". */
export function formatPaise(p) {
  const sign = p < 0 ? '-' : '';
  const a = Math.abs(p);
  const rupees = Math.trunc(a / 100).toLocaleString('en-IN');
  return `${sign}₹${rupees}${a % 100 ? '.' + String(a % 100).padStart(2, '0') : ''}`;
}

/** "ravi anna" -> "Ravi Anna" (Latin words only; Tamil script is left as spoken). */
export function niceName(s) {
  return String(s ?? '').trim().replace(/\s+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

export function newKey() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Short local date/time for history rows. */
export function shortDate(iso, lang) {
  const d = new Date(iso);
  return d.toLocaleString(lang === 'ta' ? 'ta-IN' : 'en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

/** Fraction of an amount in paise, integers only, half rounds up (same rule as the server). */
export function portionPaise(amountPaise, num, den) {
  return Math.floor((amountPaise * num * 2 + den) / (den * 2));
}

/** Plain number for reading aloud: 25050 -> "250.50", 25000 -> "250". */
export function spokenRupees(p) {
  return paiseToInput(Math.abs(p));
}

// Hands-free answers to "Is this right?" — Tamil script, Tanglish and English, plus what en-IN speech
// recognition tends to write for Tamil words ("sari" -> "sorry", "venda" -> "vendor").
const YES_WORDS = new Set([
  'sari', 'seri', 'sarri', 'saree', 'sorry', 'sariya', 'saringa', 'saringa', 'seringa',
  'ok', 'okay', 'okey', 'okk', 'yes', 'yeah', 'yep', 'aama', 'aamaa', 'ama', 'amaa', 'aamam', 'aamaam', 'amam', 'haan', 'han',
  'podu', 'podunga', 'podungo', 'save', 'confirm', 'correct', 'right', 'done',
  'சரி', 'சரிங்க', 'சரியா', 'ஓகே', 'ஓக்கே', 'ஆமா', 'ஆமாம்', 'ஆம்', 'போடு', 'போடுங்க', 'கரெக்ட்', 'எஸ்',
]);
const NO_WORDS = new Set([
  'venda', 'vendaa', 'vendam', 'vendaam', 'vena', 'venaa', 'venam', 'venaam', 'vendor', 'venta', 'wenda',
  'illa', 'illai', 'ille', 'no', 'nope', 'cancel', 'wrong', 'stop', 'thappu', 'tappu',
  'வேண்டா', 'வேண்டாம்', 'வேணாம்', 'வேணா', 'இல்ல', 'இல்லை', 'இல்லே', 'தப்பு', 'கேன்சல்', 'நோ',
]);

/**
 * What the shopkeeper said back to "Is this right?": 'yes', 'no', or null (neither / unclear).
 * A "no" word anywhere wins, so "sari illa" (not right) is a no and never saves by mistake.
 */
export function yesNo(text) {
  const words = String(text ?? '').toLowerCase().split(/[^\p{L}\p{M}]+/u).filter(Boolean);
  if (!words.length) return null;
  if (words.some((w) => NO_WORDS.has(w))) return 'no';
  if (words.some((w) => YES_WORDS.has(w))) return 'yes';
  return null;
}
