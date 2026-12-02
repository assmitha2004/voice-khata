// Cross-script matching without AI: "ரவி அண்ணா" and "Ravi anna" are the same name.
// Used offline and to double-check the AI's choice of customer.

const CONSONANT: Record<string, string> = {
  'க': 'k', 'ங': 'ng', 'ச': 's', 'ஞ': 'nj', 'ட': 't', 'ண': 'n', 'த': 'th', 'ந': 'n', 'ப': 'p', 'ம': 'm',
  'ய': 'y', 'ர': 'r', 'ல': 'l', 'வ': 'v', 'ழ': 'zh', 'ள': 'l', 'ற': 'r', 'ன': 'n',
  'ஜ': 'j', 'ஷ': 'sh', 'ஸ': 's', 'ஹ': 'h',
};
const VOWEL: Record<string, string> = {
  'அ': 'a', 'ஆ': 'aa', 'இ': 'i', 'ஈ': 'ii', 'உ': 'u', 'ஊ': 'uu', 'எ': 'e', 'ஏ': 'ee', 'ஐ': 'ai', 'ஒ': 'o', 'ஓ': 'oo', 'ஔ': 'au',
};
const SIGN: Record<string, string> = {
  'ா': 'aa', 'ி': 'i', 'ீ': 'ii', 'ு': 'u', 'ூ': 'uu', 'ெ': 'e', 'ே': 'ee', 'ை': 'ai', 'ொ': 'o', 'ோ': 'oo', 'ௌ': 'au', '்': '',
};

/** Rough Tamil script -> Latin letters ("ரவி" -> "ravi"). Latin text passes through unchanged. */
export function tamilToLatin(s: string): string {
  let out = '';
  // ட்ச / ட்சு is how Tamil writes Sanskrit "ksh" (லட்சுமி = Lakshmi).
  const chars = [...s.normalize('NFC').replace(/ட்சு(?=ம)/gu, 'க்ஷ்').replace(/ட்ச/gu, 'க்ஷ')];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (CONSONANT[c] !== undefined) {
      const next = chars[i + 1];
      if (next !== undefined && SIGN[next] !== undefined) { out += CONSONANT[c] + SIGN[next]; i++; }
      else out += CONSONANT[c] + 'a';
    } else if (VOWEL[c] !== undefined) out += VOWEL[c];
    else if (c === 'ஃ') out += 'h';
    else out += c;
  }
  return out;
}

/**
 * Sound-alike key: both scripts and common spelling variants collapse to the same string.
 * "Murugan" / "முருகன்" -> "murukan", "Karthik" / "கார்த்திக்" -> "kartik", "Anna" / "அண்ணா" -> "ana".
 */
export function phoneticKey(s: string): string {
  let t = tamilToLatin(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  t = t.replace(/[^a-z0-9 ]+/g, ' ');
  t = t
    .replace(/zh/g, 'l').replace(/ch/g, 's').replace(/sh/g, 's').replace(/[tdk]h/g, (m) => m[0] === 'k' ? 'k' : 't')
    .replace(/gh/g, 'k').replace(/bh/g, 'p').replace(/ph/g, 'p').replace(/x/g, 'ks')
    .replace(/[dt]/g, 't').replace(/[gkcq]/g, 'k').replace(/[bpf]/g, 'p').replace(/[vw]/g, 'v').replace(/z/g, 's')
    .replace(/ee|ii|ie|ea/g, 'i').replace(/oo|uu|ou/g, 'u').replace(/aa/g, 'a').replace(/e/g, 'i').replace(/o/g, 'u')
    .replace(/y(?=[aiu])/g, 'y').replace(/(\w)\1+/g, '$1')
    .replace(/\s+/g, ' ').trim();
  return t;
}

export function editDistance(a: string, b: string): number {
  const A = [...a], B = [...b];
  let prev = Array.from({ length: B.length + 1 }, (_, j) => j);
  for (let i = 1; i <= A.length; i++) {
    const cur = [i];
    for (let j = 1; j <= B.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (A[i - 1] === B[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[B.length]!;
}

// ---------- names ----------

/** Normalised key used to match spoken names to customers ("Ravi  Anna" == "ravi anna"). */
export function nameKey(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-IN');
}

/** Kinship/respect words people say with names: "Ravi anna", "Lakshmi akka", "ரவி அண்ணா". */
export const HONORIFICS = new Set([
  'anna', 'annan', 'akka', 'amma', 'ma', 'appa', 'thambi', 'thangachi', 'thatha', 'paati', 'sir', 'madam',
  'bhai', 'ji', 'chetta', 'chechi', 'aunty', 'uncle', 'mama', 'machan',
  'அண்ணா', 'அண்ணன்', 'அக்கா', 'அம்மா', 'அப்பா', 'தம்பி', 'தங்கச்சி', 'தாத்தா', 'பாட்டி', 'சார்', 'மேடம்', 'மாமா',
]);

/** Name without kinship words: "Ravi anna" -> "ravi". */
export function baseKey(name: string): string {
  const words = nameKey(name).split(' ').filter((w) => !HONORIFICS.has(w));
  return words.join(' ') || nameKey(name);
}

/** Same-sounding base name in either script: "Ravi anna" ~ "ரவி" ~ "ravi sir". */
export function nameSoundKey(name: string): string {
  return phoneticKey(baseKey(name));
}
