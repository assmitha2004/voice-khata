// Turns extractor output into a draft entry the shopkeeper confirms with one tap.
// Every check here is deterministic: the AI's output is treated as an untrusted suggestion.

import { randomUUID } from 'node:crypto';
import { moneyScan } from './address.ts';
import { itemKeys, isKnownItem } from './items.ts';
import type { Ask, Period } from './asks.ts';
import { matchCustomer, type NamedCustomer, type NameMatch } from './names.ts';
import { mentionsPayment, portionOf, findPortionWord, type ExtractedFields } from './fields.ts';
import { nameSoundKey, compareAddresses, phoneticKey, addressTokens, HONORIFICS } from './phonetic.ts';
import { findWholeBalance, hasNegation } from './settle.ts';

export type IssueCode =
  | 'AMOUNT_MISSING'        // no amount found — shopkeeper must enter/pick one
  | 'AMOUNT_NOT_IN_SPEECH'  // extractor quoted text that isn't in the transcript, or has no number in it
  | 'AMOUNT_UNCLEAR'        // number words we can't read unambiguously ("two fifty")
  | 'MULTIPLE_AMOUNTS'      // warning: several numbers were spoken; check we took the right one
  | 'CUSTOMER_MISSING'
  | 'CUSTOMER_UNCERTAIN'    // pick from candidates
  | 'CUSTOMER_NOT_FOUND'    // offer to add a new customer
  | 'ADDRESS_NEEDED'        // several customers have this name: say or tap which address
  | 'ADDRESS_DIFFERS'       // the only customer with this name lives elsewhere: them, or a new person?
  | 'KIND_CHECK'            // warning: credit/payment disagrees with payment words in the speech
  | 'POSSIBLE_REPEAT'       // warning: the same entry was saved a few minutes ago
  | 'MORE_THAN_DUE'         // warning: the payment is more than what is left on that purchase
  | 'NOTHING_DUE'           // "paid everything", but the customer owes nothing
  | 'NOT_FULL_BALANCE';     // warning: "paid everything" with an amount that isn't the balance

const WARNINGS: ReadonlySet<IssueCode> = new Set(['MULTIPLE_AMOUNTS', 'KIND_CHECK', 'POSSIBLE_REPEAT', 'MORE_THAN_DUE', 'NOT_FULL_BALANCE']);

/** A credit the payment could be towards (shown as tap-to-pick chips). */
export interface CreditOption { id: number; amountPaise: number; note: string | null; createdAt: string; remainingPaise: number }

export interface Draft {
  /** "question" / "bill": the server answers from the ledger instead of drafting an entry. */
  intent: 'entry' | 'question' | 'bill';
  /** Questions: which one (asks.ts menu) and for when. */
  ask: Ask | null;
  period: Period | null;
  transcript: string;
  kind: 'credit' | 'payment';
  amountPaise: number | null;
  /** The exact words in the transcript the amount came from — shown on the card. */
  amountText: string | null;
  /** Every amount found in the speech, for one-tap correction. */
  amountOptions: Array<{ paise: number; text: string }>;
  item: string | null;
  customer: { spokenName: string | null; spokenAddress: string | null; match: NamedCustomer | null; candidates: NamedCustomer[] };
  /** "paid half of the rice": the fraction heard. The amount is computed by our code from the chosen credit. */
  portion: { text: string; num: number; den: number } | null;
  /** Payment: the credit it is paid towards (filled by applyLedgerContext). */
  appliesTo: CreditOption | null;
  appliesOptions: CreditOption[];
  /** "Paid everything": the words that said it. The amount is the balance, from the ledger. */
  wholeBalance: { text: string } | null;
  /** The customer's balance when the draft was made (filled by applyLedgerContext). */
  balancePaise: number | null;
  /** The same entry saved minutes ago, if any (filled by applyLedgerContext). */
  repeatOf: { id: number; createdAt: string; note: string | null } | null;
  issues: IssueCode[];
  /** True when nothing blocking remains: confirm can be a single tap. */
  ready: boolean;
  extractor: 'claude' | 'local' | 'rules';
  /** Sent with the confirm request; makes repeated taps/retries save only once. */
  idempotencyKey: string;
}

const norm = (s: string) => s.normalize('NFC').toLowerCase();

/** Find `needle` in `hay` ignoring case and runs of whitespace; returns [start, end) in `hay`. */
function locate(hay: string, needle: string): [number, number] | null {
  const parts = norm(needle).trim().split(/\s+/).filter(Boolean).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!parts.length) return null;
  const m = new RegExp(parts.join('\\s+'), 'u').exec(norm(hay));
  return m ? [m.index, m.index + m[0].length] : null;
}

/**
 * Was this address really said? Either word for word, or the same place in other words/script:
 * every part of it ("Gandhi" + "street") is in the speech ("காந்தி தெரு").
 */
function addressWasSaid(transcript: string, address: string): boolean {
  if (locateLoose(transcript, address)) return true;
  const want = addressTokens(address);
  const have = new Set(addressTokens(transcript));
  return want.length > 0 && want.every((t) => have.has(t));
}

/** Every word of `needle` appears in `hay` (any order, ignoring punctuation and case). */
function locateLoose(hay: string, needle: string): boolean {
  const words = (t: string) => [...norm(t).matchAll(/[\p{L}\p{M}]+|\d+/gu)].map((m) => m[0]);
  const have = new Set(words(hay));
  const want = words(needle);
  return want.length > 0 && want.every((w) => have.has(w));
}

export function buildDraft(args: {
  transcript: string;
  fields: ExtractedFields;
  customers: NamedCustomer[];
  extractor: 'claude' | 'local' | 'rules';
}): Draft {
  const { transcript, customers, extractor } = args;
  let { fields } = args;
  const issues: IssueCode[] = [];
  // Numbers that are not money: a house number ("12 Gandhi street"), "5th cross", and
  // "oru paisa kooda baaki vekkaama" (not even one paisa left: that "oru" is not ₹1).
  const scan = moneyScan(transcript);
  if (fields.amount_text) {
    const at = locate(transcript, fields.amount_text);
    if (at && scan.excluded.some(([s, e]) => at[0] >= s && at[1] <= e + 1)) fields = { ...fields, amount_text: null };
  }

  // --- amount: value always comes from our scanner, never from the extractor ---
  let amountPaise: number | null = null;
  let amountText: string | null = null;
  if (!fields.amount_text?.trim()) {
    issues.push(scan.unclear.length && !scan.amounts.length ? 'AMOUNT_UNCLEAR' : 'AMOUNT_MISSING');
  } else {
    const span = locate(transcript, fields.amount_text);
    if (!span) {
      issues.push('AMOUNT_NOT_IN_SPEECH');
    } else {
      const [s, e] = span;
      const covered = scan.amounts.filter((a) => a.start >= s && a.end <= e);
      const touchesUnclear = scan.unclear.some((u) => u.start < e && u.end > s);
      const partial = scan.amounts.some((a) => a.start < e && a.end > s && !(a.start >= s && a.end <= e));
      if (covered.length === 1 && !partial && !touchesUnclear) {
        amountPaise = covered[0]!.paise;
        amountText = covered[0]!.text;
      } else {
        issues.push(touchesUnclear || covered.length > 1 ? 'AMOUNT_UNCLEAR' : 'AMOUNT_NOT_IN_SPEECH');
      }
    }
  }
  // A number that is part of the spoken address ("காந்தி தெரு 14") is not a second amount.
  const addressNumbers = new Set((fields.customer_address ?? '').match(/\d+/g) ?? []);
  const otherAmounts = scan.amounts.filter((a) => !(addressNumbers.has(a.text) && a.text !== amountText));
  if (amountPaise !== null && otherAmounts.length > 1) issues.push('MULTIPLE_AMOUNTS');

  // --- customer ---
  // An address only counts if it was really said (the AI must not invent one to settle who it is).
  const saidAddress = fields.customer_address?.trim() && addressWasSaid(transcript, fields.customer_address) ? fields.customer_address.trim() : null;
  const spokenAddress = saidAddress;
  // "Ravi anna paal ku 50 kuduthaar": the item can stick to the name ("Ravi anna paal").
  // If the full name is nobody but the name without its last word is someone, that last word is the item.
  if (fields.customer_id == null && fields.customer_name) {
    const parts = fields.customer_name.trim().split(/\s+/);
    const last = parts.at(-1)!;
    const shorter = parts.slice(0, -1).join(' ');
    const vague = (r: NameMatch) => r.status === 'not_found' || (r.status === 'uncertain' && r.reason === 'similar');
    // only known goods: "Ravi Kumar" must stay a (new) person, not Ravi + "kumar"
    if (parts.length >= 2 && !HONORIFICS.has(last.toLowerCase()) && isKnownItem(last)
      && vague(matchCustomer(fields.customer_name, customers, saidAddress)) && !vague(matchCustomer(shorter, customers, saidAddress))) {
      fields = { ...fields, customer_name: parts.slice(0, -1).join(' '), item: fields.item ? `${last} ${fields.item}` : last };
    }
  }
  const m = resolveCustomer({ ...fields, customer_address: saidAddress }, customers);
  let match: NamedCustomer | null = null;
  let candidates: NamedCustomer[] = [];
  if (!fields.customer_name?.trim() && m.status !== 'matched') issues.push('CUSTOMER_MISSING');
  else if (m.status === 'matched') match = m.customer;
  else if (m.status === 'uncertain') {
    candidates = m.candidates;
    issues.push(m.reason === 'same_name' ? 'ADDRESS_NEEDED' : m.reason === 'address_differs' ? 'ADDRESS_DIFFERS' : 'CUSTOMER_UNCERTAIN');
  } else issues.push('CUSTOMER_NOT_FOUND');

  // --- "paid half of it": keep the fraction only if those words really are in the speech ---
  // (A model may write "paadhi" for a spoken "பாதி": accepted only if that same fraction was really said.)
  let portion: Draft['portion'] = null;
  // "full ah kudukala" / "paadhi kooda kudukala": a negated fraction is no fraction.
  if (fields.kind === 'payment' && fields.portion_text && !hasNegation(transcript)) {
    const frac = portionOf(fields.portion_text);
    const spoken = findPortionWord(transcript);
    const spokenFrac = portionOf(spoken);
    if (frac && locate(transcript, fields.portion_text)) portion = { text: fields.portion_text.trim(), ...frac };
    else if (frac && spoken && spokenFrac && spokenFrac.num * frac.den === frac.num * spokenFrac.den) portion = { text: spoken, ...spokenFrac };
  }

  // --- "paid everything": our own word list, or the AI's reading — never when negated ("full ah kudukala") ---
  const settle = findWholeBalance(transcript);
  const wholeBalance = !hasNegation(transcript) && (settle || fields.whole_balance)
    ? { text: settle?.text ?? fields.portion_text ?? 'full' } : null;

  // --- kind cross-check ---
  const kind = fields.kind === 'payment' || wholeBalance ? 'payment' : 'credit';
  if ((kind === 'payment') !== (mentionsPayment(transcript) || !!settle)) issues.push('KIND_CHECK');

  return {
    intent: fields.intent === 'question' || fields.intent === 'bill' ? fields.intent : 'entry',
    ask: fields.intent === 'question' ? fields.ask ?? 'balance' : null,
    period: fields.intent === 'question' ? fields.period ?? null : null,
    transcript,
    kind,
    amountPaise,
    amountText,
    amountOptions: scan.amounts.map((a) => ({ paise: a.paise, text: a.text })),
    item: fields.item?.trim() || null,
    customer: { spokenName: fields.customer_name?.trim() || null, spokenAddress, match, candidates },
    portion,
    appliesTo: null,
    appliesOptions: [],
    wholeBalance,
    balancePaise: null,
    repeatOf: null,
    issues,
    ready: issues.every((i) => WARNINGS.has(i)),
    extractor,
    idempotencyKey: randomUUID(),
  };
}

/**
 * Who is this about? The AI's pick (customer_id) is a suggestion that must survive our own checks:
 * it must exist, and if other customers share the name, an address must have been said and must not
 * contradict the saved one. Without AI (or when the AI says nothing), the offline matcher decides.
 */
export function resolveCustomer(fields: ExtractedFields, customers: NamedCustomer[]): NameMatch {
  const byId = new Map(customers.map((c) => [c.id, c]));
  const spokenAddress = fields.customer_address?.trim() || null;
  const chosen = fields.customer_id != null ? byId.get(fields.customer_id) : undefined;
  if (chosen) {
    const sound = nameSoundKey(chosen.name);
    const siblings = customers.filter((c) => c.id !== chosen.id && nameSoundKey(c.name) === sound);
    const verdict = spokenAddress && chosen.address ? compareAddresses(spokenAddress, chosen.address) : null;
    if (siblings.length && !spokenAddress) return { status: 'uncertain', candidates: [chosen, ...siblings], reason: 'same_name' };
    // Same name, and the spoken address fits more than one of them ("Gandhi street" for 12 and 14 Gandhi street): ask.
    if (siblings.length && spokenAddress) {
      const fits = [chosen, ...siblings].filter((c) => compareAddresses(spokenAddress, c.address) === 'same');
      if (fits.length > 1) return { status: 'uncertain', candidates: fits, reason: 'same_name' };
      if (fits.length === 1 && fits[0]!.id !== chosen.id) return { status: 'uncertain', candidates: [chosen, ...siblings], reason: 'same_name' };
    }
    if (verdict === 'different') {
      return siblings.length
        ? { status: 'uncertain', candidates: [chosen, ...siblings], reason: 'same_name' }
        : { status: 'uncertain', candidates: [chosen], reason: 'address_differs' };
    }
    return { status: 'matched', customer: chosen };
  }
  const aiCandidates = (fields.candidate_ids ?? []).map((id) => byId.get(id)).filter((c): c is NamedCustomer => !!c);
  const offline = matchCustomer(fields.customer_name, customers, spokenAddress);
  if (offline.status !== 'not_found' || !aiCandidates.length) return offline;
  const sameName = new Set(aiCandidates.map((c) => nameSoundKey(c.name))).size === 1 && aiCandidates.length > 1;
  return { status: 'uncertain', candidates: aiCandidates.slice(0, 6), reason: sameName ? 'same_name' : 'similar' };
}

/** Round half up, integers only: fraction of an amount in paise. */
export function portionPaise(amountPaise: number, num: number, den: number): number {
  return Math.floor((amountPaise * num * 2 + den) / (den * 2));
}

/**
 * Second pass, once we know the customer: which purchase a payment is towards, the amount for
 * "paid half of it", and whether the same entry was just saved. Pure: the caller reads the ledger.
 */
export function applyLedgerContext(draft: Draft, ctx: {
  credits: CreditOption[];   // this customer's credits, newest first
  balancePaise?: number;     // what they owe now
  recentSame?: (kind: 'credit' | 'payment', amountPaise: number) => { id: number; createdAt: string; note: string | null } | null;
}): Draft {
  const d: Draft = { ...draft, issues: [...draft.issues] };
  if (ctx.balancePaise !== undefined) d.balancePaise = ctx.balancePaise;
  // "Paid everything" — unless a named item is meant ("paal ku muzhusa": just the milk).
  // A payment is linked to an item only if that item was really said (models sometimes add one).
  // Goods match across languages: "paid for milk" goes with "paal" on the bill.
  const said = itemKeys(d.transcript);
  const want = d.item ? [...itemKeys(d.item)].filter((w) => said.has(w) || (w.length >= 3 && [...said].some((s) => s.startsWith(w) && s.length - w.length <= 3))) : [];
  const forItem = (c: CreditOption) => !!c.note && [...itemKeys(c.note)].some((w) => want.includes(w));
  const itemHit = want.length > 0 && ctx.credits.some(forItem);
  if (d.kind === 'payment' && d.wholeBalance && !itemHit && ctx.balancePaise !== undefined) {
    d.portion = null;
    d.appliesTo = null;
    d.appliesOptions = ctx.credits.slice(0, 8);
    const bal = ctx.balancePaise;
    if (bal <= 0) d.issues.push('NOTHING_DUE');
    else if (d.amountPaise === null) {
      d.amountPaise = bal;
      d.amountText = d.wholeBalance.text;
      d.issues = d.issues.filter((i) => i !== 'AMOUNT_MISSING' && i !== 'AMOUNT_NOT_IN_SPEECH' && i !== 'AMOUNT_UNCLEAR');
    } else if (d.amountPaise !== bal) {
      d.issues.push('NOT_FULL_BALANCE');
    }
  } else if (d.kind === 'payment' && ctx.credits.length) {
    if (d.wholeBalance && itemHit && !d.portion) d.portion = { text: d.wholeBalance.text, num: 1, den: 1 };
    d.wholeBalance = null;
    d.appliesOptions = ctx.credits.slice(0, 8);
    if (d.portion || d.item) {
      const byItem = want.length
        ? ctx.credits.filter(forItem)
        : [];
      const pool = byItem.length ? byItem : d.portion && !d.item ? ctx.credits : [];
      d.appliesTo = pool.find((c) => c.remainingPaise > 0) ?? pool[0] ?? null;
    }
    if (d.portion && d.appliesTo && d.amountPaise === null) {
      const { num, den } = d.portion;
      d.amountPaise = num === den ? d.appliesTo.remainingPaise || d.appliesTo.amountPaise : portionPaise(d.appliesTo.amountPaise, num, den);
      d.amountText = d.portion.text;
      d.issues = d.issues.filter((i) => i !== 'AMOUNT_MISSING' && i !== 'AMOUNT_NOT_IN_SPEECH' && i !== 'AMOUNT_UNCLEAR');
    }
    if (d.appliesTo && d.amountPaise !== null && d.amountPaise > d.appliesTo.remainingPaise && d.appliesTo.remainingPaise > 0) d.issues.push('MORE_THAN_DUE');
  }
  if (d.amountPaise !== null && ctx.recentSame) {
    d.repeatOf = ctx.recentSame(d.kind, d.amountPaise);
    if (d.repeatOf) d.issues.push('POSSIBLE_REPEAT');
  }
  d.ready = d.issues.every((i) => WARNINGS.has(i));
  return d;
}
