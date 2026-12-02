// Cross-script matching without AI: "ரவி அண்ணா" and "Ravi anna" are the same name, and
// "காந்தி தெரு", "Gandhi street" and "gandhi st" are the same address.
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

// ---------- addresses ----------

/** Words that mean the same kind of place, in English, Tanglish and Tamil. */
const PLACE_WORDS: Record<string, string> = {
  street: 'street', st: 'street', str: 'street', theru: 'street', teru: 'street', veedhi: 'street', vidhi: 'street', 'தெரு': 'street', 'வீதி': 'street',
  road: 'road', rd: 'road', salai: 'road', 'சாலை': 'road', 'ரோடு': 'road', 'ரோட்': 'road',
  nagar: 'nagar', ngr: 'nagar', 'நகர்': 'nagar', colony: 'colony', 'காலனி': 'colony',
  layout: 'layout', cross: 'cross', 'கிராஸ்': 'cross', main: 'main', 'மெயின்': 'main',
  lane: 'lane', ln: 'lane', 'சந்து': 'lane', sandhu: 'lane', santhu: 'lane',
  koil: 'temple', kovil: 'temple', temple: 'temple', 'கோயில்': 'temple', 'கோவில்': 'temple',
  school: 'school', 'ஸ்கூல்': 'school', 'பள்ளி': 'school', palli: 'school',
  market: 'market', 'மார்க்கெட்': 'market', santhai: 'market', 'சந்தை': 'market',
  bus: 'bus', stand: 'stand', 'ஸ்டாண்ட்': 'stand', 'பஸ்': 'bus',
};
/** Linking words that don't identify a place ("near", "pakkam", "opposite", "la"). */
const ADDRESS_FILLER = new Set([
  'near', 'opp', 'opposite', 'behind', 'next', 'to', 'the', 'of', 'in', 'at', 'from', 'side', 'house', 'veedu', 'vidu',
  'pakkam', 'pakathula', 'pakkathula', 'kitta', 'la', 'le', 'ulla', 'irukura', 'irukkira', 'edhire', 'ethire',
  'no', 'number', 'nambar', 'namber', 'door', 'd', 'plot', 'flat', 'aam', 'am', 'veettu', 'veetu',
  'எண்', 'நம்பர்', 'நெம்பர்', 'கதவு', 'வீட்டு', 'ஆம்', 'வது',
  'பக்கம்', 'பக்கத்துல', 'அருகில்', 'எதிரே', 'எதிர்', 'பின்னால்', 'வீடு', 'ல', 'உள்ள', 'இருக்கிற',
]);
/** Kinds of place: on their own they don't tell two addresses apart. */
const GENERIC = new Set(['street', 'road', 'nagar', 'colony', 'layout', 'cross', 'main', 'lane', 'temple', 'school', 'market', 'bus', 'stand']);

/** "Near Gandhi st." -> ["kanti", "street"]; "காந்தி தெரு பக்கம்" -> ["kanti", "street"]. */
export function addressTokens(address: string | null | undefined): string[] {
  if (!address) return [];
  // House numbers stay whole ("12a", "4/12"); "5th" is a street name, kept as "5".
  const words = [...address.normalize('NFC').toLowerCase().matchAll(/\d+(?:st|nd|rd|th)(?![\p{L}])|\d+[a-z]?(?:\s*[\/-]\s*\d+[a-z]?)?(?![\p{L}\d])|\d+|[\p{L}\p{M}]+/gu)]
    .map((m) => m[0].replace(/\s+/g, '').replace('-', '/'));
  const out: string[] = [];
  for (const w of words) {
    // Tamil case endings glued to a place word: "தெருவில்", "theruvil", "roadla"
    const bare = w.replace(/(வில்|ல்|இல்|ில்|ுல|ல)$/u, '').replace(/^(.{3,}?)(vil|la|le|il)$/, '$1');
    if (ADDRESS_FILLER.has(w)) continue;
    const place = PLACE_WORDS[w] ?? PLACE_WORDS[bare];
    if (place) { out.push(place); continue; }
    if (/^\d+(st|nd|rd|th)$/.test(w)) { out.push('n' + w.replace(/\D/g, '')); continue; } // "5th cross": part of the street name
    out.push(/^\d/.test(w) ? '#' + w : phoneticKey(w));
  }
  return out.filter(Boolean);
}

export type AddressMatch = 'same' | 'maybe' | 'different';

/**
 * Offline judgement of whether two spoken/typed addresses are the same place.
 *  same:  the distinctive words agree (kind-of-place words may be dropped: "Gandhi" ~ "Gandhi street")
 *  maybe: they share a distinctive word but also differ
 *  different: nothing distinctive in common
 */
export function compareAddresses(a: string | null | undefined, b: string | null | undefined): AddressMatch {
  const A = addressTokens(a), B = addressTokens(b);
  if (!A.length || !B.length) return 'different';
  // House numbers: both said and none the same -> different houses ("12 Gandhi st" vs "14 Gandhi st").
  const hA = A.filter((t) => t.startsWith('#')), hB = B.filter((t) => t.startsWith('#'));
  if (hA.length && hB.length && !hA.some((x) => hB.includes(x))) return 'different';
  // Same house number on different streets is a different place: the street words must share something.
  const sA = A.filter((t) => !t.startsWith('#') && !GENERIC.has(t)), sB = B.filter((t) => !t.startsWith('#') && !GENERIC.has(t));
  if (sA.length && sB.length && !sA.some((x) => sB.some((y) => x === y || (x.length >= 4 && y.length >= 4 && editDistance(x, y) <= 1)))) return 'different';
  const near = (x: string, y: string) => x === y || (x.length >= 4 && y.length >= 4 && editDistance(x, y) <= 1);
  // House numbers were checked above; a number said on only one side doesn't make it a different place
  // (two people of that name on that street both stay "same", so the app still asks which one).
  const dA = A.filter((t) => !GENERIC.has(t) && !t.startsWith('#')), dB = B.filter((t) => !GENERIC.has(t) && !t.startsWith('#'));
  // Only a house number said ("number 12"): same if it is their house number.
  if ((!dA.length || !dB.length) && hA.length && hB.length && hA.some((x) => hB.includes(x))) return 'same';
  if (!dA.length || !dB.length) return A.join(' ') === B.join(' ') ? 'same' : 'different';
  const shared = dA.filter((x) => dB.some((y) => near(x, y)));
  if (!shared.length) return 'different';
  const allA = dA.every((x) => dB.some((y) => near(x, y)));
  const allB = dB.every((y) => dA.some((x) => near(x, y)));
  const kindsA = A.filter((t) => GENERIC.has(t)), kindsB = B.filter((t) => GENERIC.has(t));
  const kindsClash = kindsA.length > 0 && kindsB.length > 0 && !kindsA.some((k) => kindsB.includes(k));
  return allA && allB && !kindsClash ? 'same' : 'maybe';
}

/** Key stored with the customer so the database refuses an exact duplicate (same name + same address). */
export function addressKey(address: string | null | undefined): string {
  return addressTokens(address).join(' ');
}
