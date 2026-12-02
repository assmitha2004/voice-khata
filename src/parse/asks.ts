// Which question was asked. The AI (or these offline rules) only picks one from this fixed menu;
// our code runs the matching ledger query, so every number in the answer comes from the database.
//
//   balance        "Ravi evlo tharanum?"                       what they owe and why (the bill)
//   last_payment   "Ravi kadaisiya eppo kuduthaaru?"           their last payment: when and how much
//   last_purchase  "Ravi kadaisiya eppo paal vaanginaaru?"     their last purchase (of that item)
//   period         "Indha maasam Ravi evlo vaanginaaru?"       taken and paid in a period
//   top_debtors    "Yaaru romba baaki?"                        who owes the most (no customer)
//   collection     "Inniku evlo vasool?"                       money received in a period, all customers

export const ASKS = ['balance', 'last_payment', 'last_purchase', 'period', 'top_debtors', 'collection'] as const;
export type Ask = typeof ASKS[number];
export const PERIODS = ['today', 'yesterday', 'week', 'month'] as const;
export type Period = typeof PERIODS[number];

/** Asks about the whole shop, not one customer. */
export const SHOP_ASKS: ReadonlySet<Ask> = new Set(['top_debtors', 'collection']);

const words = (t: string) => [...t.normalize('NFC').toLowerCase().matchAll(/[\p{L}\p{M}]+|\d+/gu)].map((m) => m[0]);
const any = (w: string[], re: RegExp) => w.some((x) => re.test(x));

const LAST = /^(kadaisiya\w*|kadaisi\w*|kadasiya\w*|last|lastaa?|latest|recent\w*|munnadi|கடைசியா\S*|கடைசி\S*|லாஸ்ட்\S*)$/u;
const WHEN = /^(eppo|eppa|eppadhu|eppodhu|epo|when|எப்போ|எப்ப|எப்போது|எந்த)$/u;
const PAID = /^(kuduth\w*|koduth\w*|kudutha\w*|kattin\w*|katti\w*|paid|pay|payment|gave|vandh\w*|vanth\w*|கொடுத்\S*|குடுத்\S*|கட்டின\S*|கட்டி\S*|வந்த\S*|வந்துச்\S*|பேமெண்ட்\S*)$/u;
const BOUGHT = /^(vaangin\w*|vaangun\w*|vangin\w*|vaangi\w*|vanginaar\w*|eduthaa\w*|edutha\w*|bought|took|buy|purchase\w*|taken|வாங்கின\S*|வாங்குன\S*|வாங்கி\S*|எடுத்த\S*|எடுத்தா\S*)$/u;
const WHO = /^(yaaru|yaar|yaru|yar|who|whom|யாரு|யார்|யார)$/u;
const MOST = /^(romba|rombo|adhigam|athigam|adhigama|athigama|most|highest|top|more|max|அதிகம்\S*|ரொம்ப|அதிகமா)$/u;
const DEBT = /^(baa?k+i\w*|bakki\w*|kadan\w*|due|dues|owe\w*|pending|tharanum|tharanam|kudukkanum|kodukkanum|பாக்கி\S*|கடன்\S*|தரணும்|கொடுக்கணும்|நிலுவை\S*)$/u;
const ALL = /^(ellaar\w*|ellar\w*|ellorum|ellarum|everyone|everybody|all|list|customers|எல்லாரு\S*|எல்லார்\S*|எல்லோரு\S*|லிஸ்ட்)$/u;
const COLLECT = /^(vasool\w*|vasul\w*|vasuul\w*|collection\w*|collect\w*|kalekshan|kalakshan|received|income|varavu|வசூல்\S*|கலெக்ஷன்\S*|வரவு\S*)$/u;
const CAME = /^(vandh\w*|vanth\w*|vandhu\w*|vanthu\w*|came|got|வந்த\S*|வந்துச்\S*|வந்திருக்கு)$/u;

const PERIOD_WORDS: Array<[Period, RegExp]> = [
  ['today', /^(inniku|innaiku|innaikku|innikku|indru|today|todays|இன்னைக்கு|இன்னிக்கு|இன்று|இன்றைக்கு)$/u],
  ['yesterday', /^(nethu|nethiki|nethaiku|netru|yesterday|நேத்து|நேற்று|நேத்திக்கு)$/u],
  ['week', /^(week|weekly|vaaram|varam|vaarathula|வாரம்\S*|வாரத்து\S*|வீக்)$/u],
  ['month', /^(month|monthly|maasam|masam|maasathula|maasatthula|மாசம்\S*|மாதம்\S*|மாசத்து\S*|மாதத்து\S*|மன்த்)$/u],
];

export function findPeriod(transcript: string): Period | null {
  const w = words(transcript);
  for (const [p, re] of PERIOD_WORDS) if (any(w, re)) return p;
  return null;
}

/**
 * Offline guess at the question type. Returns null when nothing beyond the plain balance question is recognised.
 */
export function findAsk(transcript: string): { ask: Ask; period: Period | null } | null {
  const w = words(transcript);
  const period = findPeriod(transcript);
  if (any(w, WHO) && (any(w, MOST) || any(w, DEBT))) return { ask: 'top_debtors', period: null };
  if (any(w, ALL) && any(w, DEBT)) return { ask: 'top_debtors', period: null };
  // "inniku evlo vasool" / "inniku evlo vandhuchu". If a customer is named too, the caller makes it
  // that customer's "period" question ("Ravi kitta inniku evlo vandhuchu").
  if (any(w, COLLECT) || (period && any(w, CAME))) return { ask: 'collection', period: period ?? 'today' };
  const last = any(w, LAST) || any(w, WHEN);
  if (last && any(w, BOUGHT)) return { ask: 'last_purchase', period: null };
  if (last && any(w, PAID)) return { ask: 'last_payment', period: null };
  if (period && (any(w, BOUGHT) || any(w, PAID) || any(w, /^(evlo|evalo|evvalavu|எவ்வளவு|எவ்ளோ|how|much|total|mottham|மொத்தம்)$/u))) return { ask: 'period', period };
  return null;
}

/** Words that belong to the question, not the customer's name. */
export function isAskWord(word: string): boolean {
  const x = word.toLowerCase();
  return [LAST, WHEN, PAID, BOUGHT, WHO, MOST, DEBT, ALL, COLLECT, CAME].some((re) => re.test(x)) || PERIOD_WORDS.some(([, re]) => re.test(x))
    || /^(indha|intha|this|inda|இந்த|in|the|of|evlo|evalo|evvalavu|எவ்வளவு|எவ்ளோ|how|much|total|mottham|மொத்தம்|time|date|thedhi|தேதி|day|naal|நாள்)$/u.test(x);
}
