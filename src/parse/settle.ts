// "Ravi anna paid everything": recognising a FULL settlement of the account, however it is said.
// The amount is then the customer's whole balance, read from the ledger by our code (never by the AI).
//
// Built from spoken Tamil, Tanglish (many spellings) and English as used at a shop counter, plus the
// formal Tamil forms (கடன் அடைத்தல், கொடுத்துத் தீர், செலுத்திவிடு). Should be reviewed by native speakers;
// add new words to the lists below and to the test in test/settle.test.ts.

const words = (t: string) => [...t.normalize('NFC').toLowerCase().matchAll(/[\p{L}\p{M}]+|\d+/gu)].map((m) => m[0]);

/** "All / whole / full": on its own needs a payment or balance word nearby ("ellam kuduthaar", "motha baaki"). */
const WHOLE_LATIN = /^(full+|fulla+|fullah|fullaa|fully|whole|entire|entirely|complete|completely|total|totally|all|everything|muzhu|muzhus\w*|muzhuv\w*|muzhuk\w*|muzhum\w*|mulu|mulus\w*|muluv\w*|mulum\w*|moth?h?am\w*|mott?h?am\w*|motha|mothaa|mottha|ella+m\w*|ella+th\w*|ella+tt\w*|ellame|ellaame|poora\w*|pura|puraa|puravum|sagalam|sakalam|sagalathaiyum)$/;
const WHOLE_TAMIL = /^(முழு|முழுசா|முழுசும்|முழுசையும்|முழுவதும்|முழுவதுமாக|முழுவதையும்|முழுக்க|முழுமையாக|முழுமையா|முழுத்|மொத்த|மொத்தம்|மொத்தமா|மொத்தமாக|மொத்தமும்|மொத்தத்தையும்|மொத்தத்துக்கும்|எல்லா|எல்லாம்|எல்லாமே|எல்லாமும்|எல்லாத்தையும்|எல்லாவற்றையும்|எல்லாத்துக்கும்|அனைத்தும்|அனைத்தையும்|பூரா|பூராவும்|பூரவும்|சகலம்|ஃபுல்|ஃபுல்லா|ஃபுல்லாக|புல்லா|ஃபுல்லும்)$/u;

/** Strong "settled / cleared / paid off" words: mean a full settlement by themselves. */
const SETTLE_LATIN = /^(settle\w*|setil\w*|settil\w*|setl\w*|clear|cleared|clearing|clearance|clearaa|cleara|clr|adaich\w*|adaith\w*|adachu\w*|adachit\w*|adaichu\w*|theerth\w*|theerthu\w*|thirthu\w*|theerkka\w*|paidoff|payoff)$/;
const SETTLE_TAMIL = /^(செட்டில்\S*|செட்டிள்\S*|செட்டில்மென்ட்|க்ளியர்\S*|கிளியர்\S*|அடைச்\S*|அடைத்\S*|அடைச்சு\S*|தீர்த்\S*|தீர்த்து\S*|தீர்க்க\S*|செலுத்திவிட்\S*|செலுத்திட்\S*)$/u;

/** Weaker "finished / closed / cleared up": a full settlement only with an account word ("kanakku mudinjidhu"). */
const DONE_LATIN = /^(mudinj\w*|mudinch\w*|mudinth\w*|mudindh\w*|mudich\w*|mudichu\w*|close|closed|closing|finish\w*|over|done|theernj\w*|theernth\w*|theerndh\w*|thernj\w*|nil|zero)$/;
const DONE_TAMIL = /^(முடிஞ்\S*|முடிந்\S*|முடிச்\S*|முடிச்சு\S*|க்ளோஸ்\S*|குளோஸ்\S*|தீர்ந்\S*|தீந்\S*|ஓவர்|நில்|ஜீரோ)$/u;

/** Account / balance / debt words. */
const ACCOUNT = /^(kanakk?u\w*|kanak\w*|kadan\w*|kadana\w*|baa?k+i\w*|bakki\w*|nilu?vai\w*|balance\w*|due|dues|account|acc|a\/c|udhaar|udhar|pending|amount|kaasu|panam|பாக்கி\S*|கணக்கு\S*|கணக்கை|கணக்க|கடன்\S*|கடனை|நிலுவை\S*|பேலன்ஸ்\S*|அக்கவுண்ட்\S*|காசு\S*|பணம்\S*|தொகை\S*)$/u;

/** Payment verbs (in addition to fields.ts PAYMENT_WORDS) that often come with "full". */
const PAY_VERB = /^(kudu\w*|kodu\w*|kuduth\w*|koduth\w*|katt\w*|kattin\w*|paid|pay|payed|gave|given|returned|anupp\w*|anupin\w*|potta\w*|pottu\w*|pannit\w*|pannin\w*|panniy\w*|pannu\w*|vanth\w*|vandh\w*|vanthuch\w*|vandhuch\w*|vaanginen|vaangitten|vaangiyachu|vaangiyaachu|செலுத்\S*|கொடு\S*|குடு\S*|கொடுத்\S*|குடுத்\S*|கட்டி\S*|கட்டின\S*|கட்டு\S*|அனுப்\S*|பண்ணி\S*|போட்\S*|வந்த\S*|வந்துச்\S*|வாங்கிட்\S*|வாங்கியாச்\S*)$/u;

/**
 * "Not even one paisa left": "oru paisa kooda baaki vekkaama", "ஒரு பைசா பாக்கி இல்லாம". The "oru paisa" here is
 * a way of speaking, not an amount; see idiomAmountSpan().
 */
const ONE_PAISA = /(?:^|[\s,])(oru|ஒரு|ஒத்த|ottha|otha|one|1)\s*(paisa|paise|paisaa|pais|பைசா|rupa|ruba|rupaa|rubaa|rupee|ரூபாய்|ரூவா|ruva)\s*(kooda|kuda|கூட)?\s*(?=(baa?k+i|bakki|பாக்கி|vai|ve|illa|இல்ல|வை|வெ))/iu;

/** Where "oru paisa (kooda) baaki…" sits in the transcript, so the "oru" is not taken as ₹1. */
export function idiomAmountSpan(transcript: string): [number, number] | null {
  const m = ONE_PAISA.exec(transcript.normalize('NFC'));
  if (!m) return null;
  const start = m.index + (m[0].length - m[0].trimStart().length);
  return [start, m.index + m[0].length];
}

/** "Without leaving any balance": baaki illama / பாக்கி வைக்காம — and "baaki illa" after paying. */
const NO_LEFT_LATIN = /^(illa+ma+l?|illaame|illame|vai+k+a+ma+l?|ve+k+a+ma+l?|vechu?k+a+ma|vachu?k+a+ma|vaikkaame|illa|illai|ille|onnumilla|onnum)$/;
const NO_LEFT_TAMIL = /^(இல்லாம\S*|இல்லாமல்|இல்லாமே|வைக்காம\S*|வைக்காமல்|வெக்காம\S*|வச்சுக்காம\S*|இல்லை|இல்ல|ஒன்னும்|ஒன்றும்)$/u;

/**
 * Words that undo it: "full ah kudukala" (didn't pay fully), "innum baaki irukku" (still owes),
 * "half dhaan" (only half), "not everything".
 */
const NEGATIVE = /^(kudukala|kudukkala|kodukala|kodukkala|kudukkalai|kodukkalai|kudukkavillai|kodukkavillai|kudukkale|kudukkalla|kattala|kattalai|kattavillai|kattale|pannala|pannalai|pannavillai|mudiyala|mudiyalai|mudiyavillai|mudiyale|mudiyalla|theerala|theeralai|innum|inum|innumum|mattum|not|didnt|didn|didn't|never|only|partial|partly|konjam|கொடுக்கல|கொடுக்கலை|குடுக்கல|கொடுக்கவில்லை|கொடுக்கல்ல|கட்டல|கட்டலை|கட்டவில்லை|பண்ணல|பண்ணலை|பண்ணவில்லை|முடியல|முடியலை|முடியவில்லை|தீரல|தீரலை|தீரவில்லை|இன்னும்|மட்டும்|கொஞ்சம்)$/u;

const isWhole = (w: string) => WHOLE_LATIN.test(w) || WHOLE_TAMIL.test(w);
const isSettle = (w: string) => SETTLE_LATIN.test(w) || SETTLE_TAMIL.test(w);
const isDone = (w: string) => DONE_LATIN.test(w) || DONE_TAMIL.test(w);
const isAccount = (w: string) => ACCOUNT.test(w);
const isPay = (w: string) => PAY_VERB.test(w);
const isNoLeft = (w: string) => NO_LEFT_LATIN.test(w) || NO_LEFT_TAMIL.test(w);
const isNegative = (w: string) => NEGATIVE.test(w);

export interface WholeBalanceMention {
  /** The words that said it, as spoken ("full ah", "கணக்கு முடிஞ்சது"). */
  text: string;
}

/**
 * Did the speaker say the customer paid off EVERYTHING they owe?
 *  - a settle word: "settle pannitaar", "clear pannitaar", "kadan adaichitaar", "கணக்கை தீர்த்துட்டார்"
 *  - "all/full" + a payment or account word: "full ah kuduthaar", "motha baaki", "எல்லாம் கட்டிட்டார்"
 *  - "finished/closed" + an account word: "kanakku mudinjidhu", "account close"
 *  - no balance left: "baaki illama kuduthaar", "பாக்கி வைக்காம கொடுத்தார்", "paid, baaki illa"
 *  - English: "paid in full", "paid off", "paid everything"
 * …and nothing that undoes it ("kudukala", "innum", "dhaan", "not").
 * Item-specific ("paal ku muzhusa") is handled separately: the caller prefers a named item.
 */
export function findWholeBalance(transcript: string): WholeBalanceMention | null {
  const w = words(transcript);
  if (!w.length || w.some(isNegative)) return null;
  const hits: number[] = [];
  const near = (i: number, test: (x: string) => boolean, span = 3) =>
    w.some((x, j) => j !== i && Math.abs(j - i) <= span && test(x));
  w.forEach((x, i) => {
    if (isSettle(x)) hits.push(i);
    else if (isWhole(x) && (w.some(isPay) || near(i, isAccount) || w.some(isSettle) || w.some(isDone))) hits.push(i);
    else if (isDone(x) && near(i, isAccount)) hits.push(i);
    else if (isNoLeft(x) && i > 0 && isAccount(w[i - 1]!) && /^(baa?k+i|bakki|பாக்கி|கடன்|நிலுவை)/u.test(w[i - 1]!)) hits.push(i - 1, i);
  });
  // English: "paid in full", "paid off"
  const joined = ' ' + w.join(' ') + ' ';
  if (/ (paid|pay|payed) (in full|it all|off|everything|all) /.test(joined)) hits.push(0);
  if (!hits.length) return null;
  let lo = Math.max(0, Math.min(...hits));
  const hi = Math.min(w.length - 1, Math.max(...hits));
  if (lo > 0 && isAccount(w[lo - 1]!)) lo--; // "kanakku settle", "motha baaki"
  if (hi + 1 < w.length && isAccount(w[hi + 1]!) && hi === lo) return { text: w.slice(lo, hi + 2).join(' ') };
  return { text: w.slice(lo, hi + 1).join(' ') };
}

/** Settle words also mean "payment" ("kanakku settle pannitaar" has no "kuduthaar" in it). */
export function soundsLikeSettlement(transcript: string): boolean {
  return findWholeBalance(transcript) !== null;
}

/** Any word that belongs to a "paid everything" phrase (so the offline rules keep it out of names and items). */
export function isSettleWord(w: string): boolean {
  const x = w.toLowerCase();
  return isWhole(x) || isSettle(x) || isDone(x) || isAccount(x) || isNoLeft(x);
}

/** "kudukala", "innum", "not"…: the speaker said it was NOT fully paid. */
export function hasNegation(transcript: string): boolean {
  return words(transcript).some(isNegative);
}
