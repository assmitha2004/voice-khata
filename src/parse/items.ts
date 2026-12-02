// Shop goods said in English, Tanglish or Tamil: "milk" = "paal" = "பால்". Used to link a payment
// ("paid 50 for milk") to the purchase it is for ("paal" on the bill). Add words as shops use them.
import { phoneticKey } from './phonetic.ts';

const GROUPS: string[][] = [
  ['milk', 'paal', 'pal', 'பால்', 'பாலு'],
  ['rice', 'arisi', 'arsi', 'அரிசி'],
  ['oil', 'ennai', 'ennei', 'yennai', 'எண்ணெய்', 'எண்ணை'],
  ['sugar', 'sakkarai', 'sakarai', 'seeni', 'cheeni', 'சர்க்கரை', 'சக்கரை', 'சீனி'],
  ['dal', 'dhal', 'paruppu', 'parupu', 'பருப்பு'],
  ['tea', 'tea powder', 'tee', 'டீ', 'டீத்தூள்', 'தேயிலை'],
  ['coffee', 'kaapi', 'kapi', 'காபி', 'காப்பி'],
  ['egg', 'eggs', 'muttai', 'mutta', 'முட்டை'],
  ['curd', 'thayir', 'tayir', 'thair', 'தயிர்'],
  ['salt', 'uppu', 'உப்பு'],
  ['bread', 'rotti', 'bun', 'ரொட்டி', 'பிரெட்', 'பன்'],
  ['soap', 'sopu', 'soapu', 'சோப்பு', 'சோப்'],
  ['vegetables', 'vegetable', 'veggies', 'kaikari', 'kaaikari', 'காய்கறி', 'காய்'],
  ['onion', 'vengayam', 'vengaayam', 'வெங்காயம்'],
  ['tomato', 'thakkali', 'takkali', 'தக்காளி'],
  ['potato', 'urulai', 'urulaikizhangu', 'உருளை', 'உருளைக்கிழங்கு'],
  ['flour', 'maavu', 'mavu', 'மாவு', 'atta', 'maida', 'மைதா', 'ஆட்டா'],
  ['semolina', 'rava', 'ravai', 'ரவை', 'ரவா'],
  ['chilli', 'chili', 'milagai', 'mozhagai', 'மிளகாய்'],
  ['ghee', 'nei', 'நெய்'],
  ['butter', 'vennai', 'வெண்ணெய்'],
  ['banana', 'vazhaipazham', 'pazham', 'வாழைப்பழம்', 'பழம்'],
  ['water', 'thanni', 'tanni', 'தண்ணீர்', 'தண்ணி'],
  ['biscuit', 'biscuits', 'biskat', 'பிஸ்கட்'],
  ['cigarette', 'cigarettes', 'sigaret', 'சிகரெட்'],
  ['gas', 'cylinder', 'கேஸ்', 'சிலிண்டர்'],
  ['kerosene', 'mannennai', 'மண்ணெண்ணெய்'],
  ['grocery', 'groceries', 'saaman', 'saamaan', 'maligai', 'சாமான்', 'மளிகை'],
];

const GROUP_OF = new Map<string, number>();
GROUPS.forEach((g, i) => g.forEach((w) => GROUP_OF.set(phoneticKey(w), i)));

/** Keys an item is known by: its own sound-keys plus its goods group ("paal" -> {"pal", "g0"}). */
export function itemKeys(text: string | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!text) return out;
  const whole = phoneticKey(text);
  if (GROUP_OF.has(whole)) out.add('g' + GROUP_OF.get(whole));
  for (const raw of whole.split(' ')) {
    if (!raw) continue;
    // Case endings: "paalukku", "arisikku", "பாலுக்கு" -> stem
    const w = raw.replace(/(ukku|ikku|kku|uku|ku|ukaka|ukaaka|la|ila|ula|oda|ala)$/, '') || raw;
    for (const v of new Set([raw, w])) {
      out.add(v);
      const g = GROUP_OF.get(v);
      if (g !== undefined) out.add('g' + g);
    }
  }
  return out;
}

/** Same goods? "milk" ~ "paal" ~ "பால்", "arisi" ~ "அரிசி". */
export function sameItem(a: string | null | undefined, b: string | null | undefined): boolean {
  const A = itemKeys(a), B = itemKeys(b);
  for (const k of A) if (B.has(k)) return true;
  return false;
}

/** Is this word a known shop item (in any language)? */
export function isKnownItem(word: string): boolean {
  return [...itemKeys(word)].some((k) => k.startsWith('g'));
}
