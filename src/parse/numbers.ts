// Deterministic amount extraction from a transcript.
// This is the ONLY place numbers come from. The AI may point at a span of the
// transcript, but the value is always computed here, by plain code.

import { isValidEntryPaise } from '../money.ts';

export interface AmountMention {
  paise: number;
  /** The exact transcript text of the number itself (without currency words). */
  text: string;
  start: number; // index into the transcript, inclusive
  end: number;   // exclusive
  /** "₹250", "250 rs", "250 ரூபாய்" — strongly suggests this is the money amount. */
  currencyMarked: boolean;
  /** "2 kg", "ஒரு கிலோ" — this number is a quantity, not the money amount. */
  unitFollows: boolean;
}

export interface UnclearNumber { text: string; start: number; end: number; reason: string }

export interface AmountScan { amounts: AmountMention[]; unclear: UnclearNumber[] }

// ---------- lexicon ----------

interface Lex { v: number; mult?: boolean }
const LEX = new Map<string, Lex>();

function add(value: number, words: string[], mult = false): void {
  for (const w of words) {
    for (const form of tamilConnectiveForms(w)) {
      if (!LEX.has(form)) LEX.set(form, { v: value, mult });
    }
  }
}

/** Tamil joins numbers with connective forms: இருபது→இருபத்து, நூறு→நூற்று, ஆயிரம்→ஆயிரத்து (and Tanglish equivalents). */
function tamilConnectiveForms(w: string): string[] {
  const out = [w];
  const sub = (re: RegExp, reps: string[]) => { if (re.test(w)) for (const r of reps) out.push(w.replace(re, r)); };
  sub(/து$/u, ['த்து', 'த்தி']);
  sub(/று$/u, ['ற்று', 'த்து', 'த்தி']);
  sub(/ம்$/u, ['த்து', 'த்தி']);
  sub(/(dh|th)u$/, ['thu', 'dhu', 'thi', 'dhi']);
  sub(/ooru$/, ['ootri', 'ootru', 'oothi']);
  sub(/uru$/, ['utri', 'uthi']);
  sub(/iram$/, ['irathu', 'irathi']);
  return out;
}

// English
add(1, ['one']); add(2, ['two']); add(3, ['three']); add(4, ['four']); add(5, ['five']);
add(6, ['six']); add(7, ['seven']); add(8, ['eight']); add(9, ['nine']); add(10, ['ten']);
add(11, ['eleven']); add(12, ['twelve']); add(13, ['thirteen']); add(14, ['fourteen']); add(15, ['fifteen']);
add(16, ['sixteen']); add(17, ['seventeen']); add(18, ['eighteen']); add(19, ['nineteen']);
add(20, ['twenty']); add(30, ['thirty']); add(40, ['forty', 'fourty']); add(50, ['fifty']);
add(60, ['sixty']); add(70, ['seventy']); add(80, ['eighty']); add(90, ['ninety']);
add(100, ['hundred'], true); add(1000, ['thousand'], true); add(100000, ['lakh', 'lakhs', 'lac', 'lacs'], true);

// Tamil script (formal + spoken forms)
add(1, ['ஒன்று', 'ஒன்னு', 'ஒரு']); add(2, ['இரண்டு', 'ரெண்டு']); add(3, ['மூன்று', 'மூணு']);
add(4, ['நான்கு', 'நாலு']); add(5, ['ஐந்து', 'அஞ்சு']); add(6, ['ஆறு']); add(7, ['ஏழு']);
add(8, ['எட்டு']); add(9, ['ஒன்பது']); add(10, ['பத்து']);
add(11, ['பதினொன்று', 'பதினொன்னு']); add(12, ['பன்னிரண்டு', 'பன்னெண்டு']); add(13, ['பதின்மூன்று', 'பதிமூணு']);
add(14, ['பதினான்கு', 'பதினாலு']); add(15, ['பதினைந்து', 'பதினஞ்சு']); add(16, ['பதினாறு']);
add(17, ['பதினேழு']); add(18, ['பதினெட்டு']); add(19, ['பத்தொன்பது']);
add(20, ['இருபது']); add(30, ['முப்பது']); add(40, ['நாற்பது', 'நாப்பது']); add(50, ['ஐம்பது', 'அம்பது']);
add(60, ['அறுபது']); add(70, ['எழுபது']); add(80, ['எண்பது', 'எம்பது']); add(90, ['தொண்ணூறு']);
add(100, ['நூறு'], true);
add(200, ['இருநூறு', 'எறநூறு']); add(300, ['முந்நூறு', 'முன்னூறு']); add(400, ['நானூறு', 'நாநூறு']);
add(500, ['ஐநூறு', 'அஞ்சுநூறு']); add(600, ['அறுநூறு']); add(700, ['எழுநூறு']); add(800, ['எண்ணூறு']);
add(900, ['தொள்ளாயிரம்']);
add(1000, ['ஆயிரம்'], true);
add(2000, ['இரண்டாயிரம்', 'ரெண்டாயிரம்']); add(3000, ['மூவாயிரம்', 'மூணாயிரம்']);
add(4000, ['நான்காயிரம்', 'நாலாயிரம்']); add(5000, ['ஐயாயிரம்', 'அஞ்சாயிரம்']); add(6000, ['ஆறாயிரம்']);
add(7000, ['ஏழாயிரம்']); add(8000, ['எட்டாயிரம்']); add(9000, ['ஒன்பதாயிரம்']); add(10000, ['பத்தாயிரம்']);
add(100000, ['லட்சம்', 'லச்சம்'], true);

// Tanglish (romanised Tamil, as speech-to-text often outputs)
add(1, ['onnu', 'onru', 'oru']); add(2, ['rendu', 'randu', 'irandu']); add(3, ['moonu', 'munu', 'moondru']);
add(4, ['naalu', 'nalu', 'naangu']); add(5, ['anju', 'ainthu', 'aindhu']); add(6, ['aaru']);
add(7, ['ezhu', 'yezhu']); add(8, ['ettu']); add(9, ['onbadhu', 'onbathu', 'ombodhu', 'ombadhu']);
add(10, ['pathu', 'paththu']);
add(20, ['iruvadhu', 'irupathu', 'irubathu']); add(30, ['muppadhu', 'muppathu']);
add(40, ['narpadhu', 'naappadhu', 'naapathu']); add(50, ['aimbadhu', 'aimbathu', 'ambadhu', 'ambathu']);
add(60, ['aruvadhu', 'arubadhu', 'arubathu']); add(70, ['ezhuvadhu', 'ezhubathu']); add(80, ['enbadhu', 'embadhu', 'embathu']);
add(90, ['thonnooru', 'thonnuru']);
add(100, ['nooru', 'nuru'], true);
add(200, ['irunooru', 'irunuru']); add(300, ['munnooru', 'munnuru']); add(400, ['naanooru', 'nanuru']);
add(500, ['ainooru', 'ainuru', 'anjunooru']); add(600, ['arunooru']); add(700, ['ezhunooru']); add(800, ['ennooru']);
add(900, ['thollayiram', 'tholaayiram']);
add(1000, ['aayiram', 'ayiram'], true);
add(2000, ['rendaayiram', 'rendayiram']); add(3000, ['moovaayiram', 'moovayiram']); add(4000, ['naalaayiram', 'nalayiram']);
add(5000, ['anjaayiram', 'aiyaayiram', 'anjayiram']); add(10000, ['pathaayiram', 'pathayiram']);
add(100000, ['latcham', 'laksham', 'lacham'], true);

const CURRENCY = new Set(['rs', 'rupees', 'rupee', 'rupa', 'rupai', 'roopa', 'rupaay', 'inr', 'ரூபாய்', 'ரூபா', 'ரூ']);
const UNITS = new Set([
  'kg', 'kgs', 'kilo', 'kilos', 'g', 'gm', 'gms', 'gram', 'grams', 'l', 'ltr', 'litre', 'litres', 'liter', 'liters',
  'ml', 'packet', 'packets', 'pkt', 'pc', 'pcs', 'piece', 'pieces', 'dozen', 'bottle', 'bottles', 'cup', 'cups',
  'கிலோ', 'கி', 'கிராம்', 'லிட்டர்', 'பாக்கெட்', 'டஜன்', 'பீஸ்', 'பாட்டில்', 'கப்',
]);
const JOINERS = new Set(['and']);

export const isCurrencyWord = (w: string) => CURRENCY.has(w.toLowerCase());

// ---------- tokenizer ----------

interface Tok { kind: 'digits' | 'word' | 'rupee'; text: string; start: number; end: number }

function tokenize(s: string): Tok[] {
  const out: Tok[] = [];
  const re = /(\d+(?:,\d+)*(?:\.\d+)?)|([\p{L}\p{M}]+)|(₹)/gu;
  for (const m of s.matchAll(re)) {
    const kind = m[1] ? 'digits' : m[2] ? 'word' : 'rupee';
    out.push({ kind, text: m[0], start: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

/** "1,25,000" / "1,250" / "250.5" -> paise, or null if the digit string is malformed. */
function digitsToPaise(t: string): number | null {
  const s = t;
  const grouped = /^\d{1,3}(,\d{2})*,\d{3}(\.\d{1,2})?$/.test(s) || /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s);
  if (s.includes(',') && !grouped) return null;
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s.replace(/,/g, ''));
  if (!m || m[1]!.length > 12) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

const tz = (n: number) => { if (n === 0) return Infinity; let k = 0; while (n % 10 === 0) { n /= 10; k++; } return k; };

/**
 * Evaluate a run of number items (in rupees). Rejects orderings that don't form one
 * unambiguous number, e.g. "two fifty" (is it 250 or 52?) -> null, never a guess.
 */
function evalRun(items: Array<{ v: number; mult?: boolean }>): number | null {
  let total = 0, group = 0;
  for (const { v, mult } of items) {
    if (mult) {
      const g = group || 1;
      if (v === 100) { if (g >= 10) return null; group = g * 100; continue; }
      const val = g * v;
      if (total !== 0 && val >= 10 ** tz(total)) return null;
      total += val; group = 0;
    } else {
      const ref = group !== 0 ? group : total;
      if (ref !== 0 && v >= 10 ** tz(ref)) return null;
      group += v;
    }
  }
  const r = total + group;
  return r > 0 ? r : null;
}

// ---------- scanner ----------

export function scanAmounts(transcript: string): AmountScan {
  const toks = tokenize(transcript);
  const amounts: AmountMention[] = [];
  const unclear: UnclearNumber[] = [];
  const lex = (t: Tok | undefined) => (t?.kind === 'word' ? LEX.get(t.text.toLowerCase()) : undefined);

  let i = 0;
  while (i < toks.length) {
    const t = toks[i]!;
    const startsRun = t.kind === 'digits' || lex(t) !== undefined;
    if (!startsRun) { i++; continue; }

    // Collect a run: words chain freely; a digit token may only start a run or follow a multiplier,
    // and may only be followed by a multiplier word (so "2 250" stays two separate numbers).
    let j = i;
    const items: Array<{ v: number; mult?: boolean }> = [];
    let decimalPaise: number | null = null; // for a lone "250.50" or "1.5 lakh"
    let bad = false;
    while (j < toks.length) {
      const cur = toks[j]!;
      if (cur.kind === 'digits') {
        const prev = items[items.length - 1];
        if (items.length > 0 && !prev?.mult) break;
        const p = digitsToPaise(cur.text);
        if (p === null) { bad = true; j++; break; }
        if (p % 100 !== 0) {
          if (items.length > 0) { bad = true; j++; break; }
          decimalPaise = p;
        }
        items.push({ v: Math.floor(p / 100) });
        j++;
        if (!lex(toks[j])?.mult) break;
        continue;
      }
      const l = lex(cur);
      if (l) {
        if (decimalPaise !== null && !l.mult) break;
        items.push(l); j++; continue;
      }
      if (cur.kind === 'word' && JOINERS.has(cur.text.toLowerCase()) && lex(toks[j + 1]) && items.length) { j++; continue; }
      break;
    }
    const first = toks[i]!, last = toks[j - 1]!;
    const text = transcript.slice(first.start, last.end);

    let paise: number | null = null;
    if (!bad) {
      if (decimalPaise !== null) {
        const mults = items.slice(1).map((x) => x.v);
        paise = mults.reduce((acc, m) => acc * m, decimalPaise);
      } else {
        const rupees = evalRun(items);
        paise = rupees === null ? null : rupees * 100;
      }
    }

    if (paise === null || !isValidEntryPaise(paise)) {
      unclear.push({ text, start: first.start, end: last.end, reason: paise === null ? 'unclear number' : 'out of range' });
    } else {
      const before = toks[i - 1], after = toks[j], after2 = toks[j + 1];
      const currencyMarked = before?.kind === 'rupee' || (before?.kind === 'word' && isCurrencyWord(before.text))
        || (after?.kind === 'word' && isCurrencyWord(after.text));
      const unitFollows = after?.kind === 'word' && UNITS.has(after.text.toLowerCase())
        && !(after2?.kind === 'word' && isCurrencyWord(after2.text));
      amounts.push({ paise, text, start: first.start, end: last.end, currencyMarked, unitFollows });
    }
    i = j;
  }
  return { amounts, unclear };
}
