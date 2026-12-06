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

// Phone numbers said aloud: speech-to-text may give digits ("98765"), words ("nine eight", "ஒன்பது எட்டு",
// "onbathu ettu"), or both, with "double"/"triple" for repeats. These words become digits.
const DIGIT_WORDS = new Map(Object.entries({
  zero: '0', oh: '0', o: '0', one: '1', two: '2', to: '2', too: '2', three: '3', four: '4', for: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  poojyam: '0', pujyam: '0', poojiyam: '0', saibar: '0', siber: '0', cipher: '0',
  onnu: '1', ondru: '1', onru: '1', rendu: '2', randu: '2', irandu: '2', moonu: '3', munu: '3', moondru: '3', naalu: '4', nalu: '4', naangu: '4',
  anju: '5', anchu: '5', aindhu: '5', ainthu: '5', aaru: '6', aru: '6', ezhu: '7', elu: '7', yezhu: '7', ettu: '8', yettu: '8', onbathu: '9', onbadhu: '9', ombodhu: '9', ombathu: '9',
  'பூஜ்ஜியம்': '0', 'பூஜ்யம்': '0', 'பூஜியம்': '0', 'சைபர்': '0', 'ஜீரோ': '0', 'ஒன்று': '1', 'ஒண்ணு': '1', 'ஒன்னு': '1', 'ஒன்': '1',
  'இரண்டு': '2', 'ரெண்டு': '2', 'ரெண்டா': '2', 'டூ': '2', 'மூன்று': '3', 'மூணு': '3', 'த்ரீ': '3', 'நான்கு': '4', 'நாலு': '4', 'ஃபோர்': '4',
  'ஐந்து': '5', 'அஞ்சு': '5', 'ஃபைவ்': '5', 'ஆறு': '6', 'சிக்ஸ்': '6', 'ஏழு': '7', 'செவன்': '7', 'எட்டு': '8', 'எய்ட்': '8', 'ஒன்பது': '9', 'நைன்': '9',
}));
const REPEAT_WORDS = new Map(Object.entries({ double: 2, triple: 3, 'டபுள்': 2, 'டபிள்': 2, 'ட்ரிபிள்': 3, 'டிரிபிள்': 3 }));

/** All the digits said, in order: "nine eight double four 5 6" -> "984456". Other words are skipped. */
export function spokenDigits(text) {
  const words = String(text ?? '').toLowerCase().normalize('NFC').match(/[\p{L}\p{M}]+|\d+/gu) ?? [];
  let out = '', repeat = 1;
  for (const w of words) {
    const d = /^\d+$/.test(w) ? w : DIGIT_WORDS.get(w);
    if (d) { out += d[0].repeat(repeat) + d.slice(1); repeat = 1; continue; }
    repeat = REPEAT_WORDS.get(w) ?? 1;
  }
  return out;
}

const STOP_WORDS = new Set(['stop', 'enough', 'niruthu', 'nirutthu', 'niruthunga', 'podhum', 'pothum', 'podum',
  'நிறுத்து', 'நிறுத்துங்க', 'போதும்', 'ஸ்டாப்']);

/** "போதும்" / "stop" said on its own: end voice mode. A longer sentence with "stop" in it is not this. */
export function isStop(text) {
  const words = String(text ?? '').toLowerCase().split(/[^\p{L}\p{M}]+/u).filter(Boolean);
  return words.length > 0 && words.length <= 3 && words.some((w) => STOP_WORDS.has(w));
}
