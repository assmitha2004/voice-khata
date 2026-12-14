// Smart replies: the AI writes the WORDS of the answer, our code puts in every number.
//
//   1. factsFor() turns the customer's bill into labelled blanks: {balance}, {item1}, {item1_amount}…
//   2. The AI sees only the labels and what they mean — never an amount — and writes a short reply with them.
//   3. checkReply() throws the reply away if it has any digit, number word, currency word or unknown label,
//      or leaves out the balance. The caller then keeps the fixed (template) reply.
//   4. fillReply() puts the real values from the ledger into the blanks.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod/v4';
import type { Bill } from '../ledger.ts';
import { formatPaise } from '../money.ts';
import { MODEL, ExtractError, type ExtractUsage } from './claude.ts';
import { ollamaJson, type LocalModel } from './local.ts';
import { groqJson, type GroqModel } from './groq.ts';

export type Lang = 'ta' | 'en';

export interface Fact {
  /** What the blank means, shown to the AI (no amounts in here). */
  meaning: string;
  /** Shown on screen ("₹310", "2 டிசம்பர்", "அரிசி"). */
  display: string;
  /** Read aloud ("310 ரூபாய்"). */
  speech: string;
  /** Money blanks: currency words the AI adds after them are dropped. */
  money?: boolean;
  /** Payment blanks: the credit label this payment was towards (null = paid against the account in general). */
  towards?: string | null;
}
export type Facts = Record<string, Fact>;

/** How many recent bill lines the AI may talk about. */
const MAX_LINES = 6;

function money(paise: number, lang: Lang, meaning: string): Fact {
  const rupees = formatPaise(Math.abs(paise)).replace('₹', '');
  return { meaning, display: formatPaise(Math.abs(paise)), speech: `${rupees} ${lang === 'ta' ? 'ரூபாய்' : 'rupees'}`, money: true };
}
function day(iso: string, lang: Lang, meaning: string): Fact {
  const s = new Date(iso).toLocaleDateString(lang === 'ta' ? 'ta-IN' : 'en-IN', { day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' });
  return { meaning, display: s, speech: s };
}
function text(value: string, meaning: string): Fact {
  return { meaning, display: value, speech: value };
}

/** The bill as labelled blanks. Everything here comes from the ledger. */
export function factsFor(name: string, bill: Bill, lang: Lang): Facts {
  const f: Facts = { name: text(name, 'the customer') };
  if (bill.balance_paise > 0) f.balance = money(bill.balance_paise, lang, 'what the customer owes now, in total');
  else if (bill.balance_paise < 0) f.advance = money(bill.balance_paise, lang, 'customer has paid this much in advance (owes nothing)');
  if (bill.taken_paise > 0) f.taken = money(bill.taken_paise, lang, 'total taken on credit in this bill');
  if (bill.paid_paise > 0) f.paid = money(bill.paid_paise, lang, 'total paid in this bill');
  if (bill.opening_paise > 0) f.earlier = money(bill.opening_paise, lang, 'old balance carried from before these lines');

  const goods = lang === 'ta' ? 'சாமான்' : 'goods';
  const lines = bill.lines.slice(-MAX_LINES);
  const creditLabel = new Map<number, string>();
  let ci = 0, pi = 0;
  for (const l of lines) {
    if (l.kind === 'credit') {
      const k = `item${++ci}`;
      creditLabel.set(l.id, k);
      f[k] = text(l.note?.trim() || goods, `a thing taken on credit`);
      f[`${k}_amount`] = money(l.amount_paise, lang, `price of ${k}`);
      f[`${k}_date`] = day(l.created_at, lang, `date ${k} was taken`);
      const left = Math.max(0, l.amount_paise - l.paid_towards_paise);
      if (l.paid_towards_paise > 0) f[`${k}_paid`] = money(l.paid_towards_paise, lang, `paid so far towards ${k} specifically`);
      f[`${k}_left`] = left > 0
        ? money(left, lang, `still unpaid on ${k}`)
        : text(lang === 'ta' ? 'முழுசா கட்டியாச்சு' : 'fully paid', `${k} is fully paid`);
    } else {
      const k = `pay${++pi}`;
      const towards = l.applies_to ? creditLabel.get(l.applies_to.id) ?? null : null;
      f[`${k}_amount`] = { ...money(l.amount_paise, lang, towards ? `a payment made towards ${towards}` : 'a payment made against the account in general (NOT towards any one item)'), towards };
      f[`${k}_date`] = day(l.created_at, lang, `date of ${k}_amount`);
      if (l.applies_to && !towards) f[`${k}_for`] = text(l.applies_to.note?.trim() || goods, `an older item ${k}_amount was paid towards`);
    }
  }
  if (bill.lines.length > lines.length) f.older = text(String(bill.lines.length - lines.length), 'how many older lines are not listed');
  return f;
}

/** The table the AI sees: label and meaning, never the value of an amount or date. */
export function labelTable(f: Facts): string {
  const labels = Object.entries(f).map(([k, v]) => {
    // Names and items are words the shopkeeper said; the AI needs them to choose good wording.
    const shown = !v.money && /^(name|item\d+|pay\d+_for)$/.test(k) ? ` (= ${v.display})` : '';
    return `{${k}} — ${v.meaning}${shown}`;
  });
  // The account spelled out line by line, so the AI doesn't have to work out what goes with what.
  const story: string[] = [];
  for (const k of Object.keys(f)) {
    let m: RegExpMatchArray | null;
    if ((m = k.match(/^item(\d+)$/))) {
      const i = `item${m[1]}`;
      story.push(`- took {${i}} for {${i}_amount} on {${i}_date}` + (f[`${i}_paid`] ? `; paid towards it so far: {${i}_paid}` : '; nothing paid towards it specifically') + `; still unpaid on it: {${i}_left}`);
    } else if ((m = k.match(/^pay(\d+)_amount$/))) {
      const p = `pay${m[1]}`, to = f[k]!.towards;
      story.push(`- paid {${p}_amount} on {${p}_date}` + (to ? `, towards {${to}} only` : f[`${p}_for`] ? `, towards an older {${p}_for}` : ', against the account in general (not for any one item)'));
    }
  }
  return labels.join('\n') + (story.length ? `\n\nThe account, oldest first:\n${story.join('\n')}` : '')
    + (f.balance ? `\nTotal still to pay: {balance}` : '');
}

const PLACEHOLDER = /\{([a-z0-9_]+)\}/g;
const CURRENCY = /₹|ரூபாய்\S*|ரூபா\S*|ரூவா\S*|\brupees?\b|\brupaa?y?\b|\brs\.?(?=\s|$)|\binr\b/iu;
/** Numbers spelled as words: the AI might try to say an amount without digits. */
const NUMBER_WORDS = new Set([
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'twenty', 'thirty', 'forty',
  'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'hundreds', 'thousand', 'thousands', 'lakh', 'lakhs', 'crore', 'half', 'quarter',
  'onnu', 'rendu', 'moonu', 'naalu', 'anju', 'aaru', 'ezhu', 'ettu', 'ombodhu', 'patthu', 'pathu', 'nooru', 'aayiram', 'latcham', 'laksham', 'paadhi', 'kaal', 'mukkaal',
  'ஒன்று', 'ஒன்னு', 'இரண்டு', 'ரெண்டு', 'மூன்று', 'மூணு', 'நான்கு', 'நாலு', 'ஐந்து', 'அஞ்சு', 'ஆறு', 'ஏழு', 'எட்டு', 'ஒன்பது', 'பத்து',
  'இருபது', 'முப்பது', 'நாற்பது', 'ஐம்பது', 'அம்பது', 'நூறு', 'நூத்தி', 'ஆயிரம்', 'லட்சம்', 'கோடி', 'பாதி', 'அரை', 'முக்கால்',
]);
const NUMBER_STEMS = /^(இருநூ|முந்நூ|முன்னூ|நானூ|ஐநூ|அறுநூ|எழுநூ|எண்ணூ|தொள்ளாயிர|ஆயிரத்|லட்சத்|நூற்|நூத்)/u;

export type ReplyCheck = { ok: true; template: string } | { ok: false; why: string };

/** Is the AI's reply safe to show? Returns the cleaned template, or why it was thrown away. */
export function checkReply(raw: string, facts: Facts, must?: string[][]): ReplyCheck {
  let s = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!s) return { ok: false, why: 'empty' };
  if (s.length > 600) return { ok: false, why: 'too long' };
  // "{balance} ரூபாய்" -> "{balance}": the blank already carries the currency.
  s = s.replace(/\{([a-z0-9_]+)\}(\s*)(₹|ரூபாய்\S*|ரூபா\S*|ரூவா\S*|rupees?\b|rs\.?)/giu, (m, k: string) => (facts[k]?.money ? `{${k}}` : m));
  // "{item1} க்கு" -> "{item1}க்கு": Tamil case endings join the word.
  s = s.replace(/\}\s+-?(க்கு|கு|ல|லே|ஓட|ஆல|கிட்ட|உம்)(?=$|[\s,.!?])/gu, '}$1');
  for (const m of s.matchAll(PLACEHOLDER)) if (!facts[m[1]!]) return { ok: false, why: `unknown label {${m[1]}}` };
  const bare = s.replace(PLACEHOLDER, ' ');
  if (/[{}]/.test(bare)) return { ok: false, why: 'broken label' };
  if (/\p{Nd}/u.test(bare)) return { ok: false, why: 'has a digit' };
  if (CURRENCY.test(bare)) return { ok: false, why: 'currency outside a label' };
  const words = [...bare.toLowerCase().matchAll(/[\p{L}\p{M}]+/gu)].map((m) => m[0]);
  const num = words.find((w) => NUMBER_WORDS.has(w) || NUMBER_STEMS.test(w));
  if (num) return { ok: false, why: `number word "${num}"` };
  if (/(^|[^\p{L}\p{M}])(only|just|mattum|மட்டும்|மட்டுந்தான்|மட்டும்தான்)(?=$|[^\p{L}\p{M}])/iu.test(bare)) return { ok: false, why: 'says "only" (a claim we cannot check)' };
  const wrong = wrongLink(s, facts);
  if (wrong) return { ok: false, why: wrong };
  if (must) {
    // Each group: at least one of these labels (what was asked) must be in the reply.
    for (const g of must) if (!g.some((k) => s.includes(`{${k}}`))) return { ok: false, why: `does not say {${g.join('} or {')}}` };
  } else {
    if (facts.balance && !s.includes('{balance}')) return { ok: false, why: 'does not say the balance' };
    if (facts.advance && !s.includes('{advance}')) return { ok: false, why: 'does not say the advance' };
  }
  return { ok: true, template: s };
}

/**
 * A payment tied to the wrong item: "{item2}-க்கு {pay1_amount} கொடுத்தாரு" when pay1 was towards item1.
 * Checked per sentence: an item marked as what the money was "for" must be the payment's own item,
 * and a sentence about a payment towards an item that names other items must also name that item.
 */
function wrongLink(s: string, facts: Facts): string | null {
  for (const sentence of s.split(/[.!?।\n]+/)) {
    const pays = [...sentence.matchAll(/\{(pay\d+)_amount\}/g)].map((m) => m[1]!);
    if (!pays.length) continue;
    const items = new Set([...sentence.matchAll(/\{(item\d+)\}/g)].map((m) => m[1]!));
    // "{item2}-க்கு {pay1_amount}", "{item2} எடுத்ததுக்கு {pay1_amount}", "{pay1_amount} for {item2}"
    const said: Array<[string, string]> = [
      ...[...sentence.matchAll(/\{(item\d+)\}\s*-?\s*(?:க்கு|கு|kku|ku|எடுத்ததுக்கு|வாங்கினதுக்கு|காசு|பணம்|kaasu|panam)\S*\s+(?:[^\s{]+\s+){0,2}?\{(pay\d+)_amount\}/giu)].map((m) => [m[2]!, m[1]!] as [string, string]),
      ...[...sentence.matchAll(/\{(pay\d+)_amount\}\s+(?:[^\s{]+\s+){0,2}?(?:for|towards|against)\s+(?:the\s+)?\{(item\d+)\}/gi)].map((m) => [m[1]!, m[2]!] as [string, string]),
    ];
    for (const [p, it] of said) {
      const to = facts[`${p}_amount`]?.towards ?? null;
      if (it !== to) return `ties {${p}_amount} to {${it}}, but it was ${to ? `for {${to}}` : 'for the account in general'}`;
    }
    for (const p of pays) {
      const to = facts[`${p}_amount`]?.towards ?? null;
      if (to && items.size && !items.has(to) && pays.length === 1) return `talks about {${p}_amount} with other items but not {${to}}`;
    }
  }
  return null;
}

/** Put the ledger's values into the blanks. */
export function fillReply(template: string, facts: Facts): { text: string; speech: string } {
  return {
    text: template.replace(PLACEHOLDER, (m, k: string) => facts[k]?.display ?? m),
    speech: template.replace(PLACEHOLDER, (m, k: string) => facts[k]?.speech ?? m),
  };
}

export const ReplySchema = z.object({ reply: z.string() });

export function replySystem(lang: Lang, focus?: string): string {
  return `You write the reply that a shop's credit-notebook app says to the shopkeeper, out loud and on screen.
The shopkeeper asked about the shop's credit notebook. Answer like a helpful shop assistant: short, warm, natural.

Language: ${lang === 'ta'
    ? 'Tamil, the way people speak at a Tamil Nadu shop counter (colloquial, Tamil script; common English shop words are fine).'
    : 'simple Indian English.'}

You are NOT given any amounts or dates. Use the labels in curly braces, copied exactly, wherever an amount,
date, name or item goes; the app fills them in. Rules:
- NEVER write a digit, a number in words (one, hundred, நூறு, ஆயிரம், பாதி…) or a currency word/symbol (₹, rupees, ரூபாய்).
  Amount labels already include the currency.
- Use only labels from the list. Do not invent labels, items, payments or dates.
${focus ?? `- If there is a {balance} label you MUST say it, first. Then briefly say why: the main items taken and any payments.
- If there is an {advance} label, say they owe nothing and have that much in advance.
- If neither, say they owe nothing.`}
- Say only what the labels and "The account" list say. A payment goes with the item it says, and a general payment with no item.
  Never say "only", "just" or "மட்டும்".
- At most 3 short sentences. No greetings, no questions back, no lists or line breaks.
- Answer what was asked (e.g. if asked about one item, focus on that item, but still say {balance}).`;
}

export function replyPrompt(question: string, facts: Facts): string {
  return `Labels you can use:\n${labelTable(facts)}\n\n<shopkeeper_said>${question}</shopkeeper_said>\n\nWrite the reply.`;
}

export interface WriteReplyOpts {
  client?: Anthropic | null;
  model?: string;
  groq?: GroqModel | null;
  local?: LocalModel | null;
  onUsage?: (u: ExtractUsage) => void;
}

/** Ask the AI for the reply's wording. Throws if no AI is set up or it fails. */
export async function writeReplyTemplate(question: string, facts: Facts, lang: Lang, o: WriteReplyOpts, focus?: string): Promise<string> {
  const system = replySystem(lang, focus), user = replyPrompt(question, facts);
  if (o.client) {
    const model = o.model ?? MODEL;
    const started = Date.now();
    const r = await o.client.beta.messages.parse(
      { model, max_tokens: 1024, output_config: { effort: 'low', format: betaZodOutputFormat(ReplySchema) }, system, messages: [{ role: 'user', content: user }] },
      { timeout: 15_000, maxRetries: 1 },
    );
    o.onUsage?.({ model: r.model, inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens, ms: Date.now() - started });
    if (r.stop_reason !== 'end_turn' || !r.parsed_output) throw new ExtractError(`reply not usable (${r.stop_reason})`);
    return r.parsed_output.reply;
  }
  if (o.groq) {
    const { value, usage } = await groqJson({ ...o.groq, timeoutMs: o.groq.timeoutMs ?? 20_000 }, system, user, ReplySchema);
    o.onUsage?.(usage);
    return value.reply;
  }
  if (o.local) {
    const { value, usage } = await ollamaJson({ ...o.local, timeoutMs: o.local.timeoutMs ?? 60_000 }, system, user, ReplySchema);
    o.onUsage?.(usage);
    return value.reply;
  }
  throw new ExtractError('no AI model set up');
}

export type SmartReply =
  | { ok: true; text: string; speech: string; template: string }
  | { ok: false; why: string };

/** The whole thing: facts -> AI wording -> checks -> real values. Never throws; ok:false means "keep the fixed reply". */
export async function smartReply(question: string, name: string, bill: Bill, lang: Lang, o: WriteReplyOpts): Promise<SmartReply> {
  return smartReplyFor(question, { facts: factsFor(name, bill, lang) }, lang, o);
}

/** A question's facts, what the reply must contain, and what to focus on (asks other than the balance). */
export interface ReplyPlan { facts: Facts; must?: string[][]; focus?: string }

export async function smartReplyFor(question: string, plan: ReplyPlan, lang: Lang, o: WriteReplyOpts): Promise<SmartReply> {
  const { facts, must, focus } = plan;
  let raw: string;
  try { raw = await writeReplyTemplate(question, facts, lang, o, focus); } catch (e) { return { ok: false, why: String(e instanceof Error ? e.message : e) }; }
  const c = checkReply(raw, facts, must);
  if (!c.ok) return { ok: false, why: `${c.why}: ${raw.slice(0, 200)}` };
  return { ok: true, template: c.template, ...fillReply(c.template, facts) };
}

// ---------- the other questions (asks.ts menu) ----------

const PERIOD_TEXT: Record<Lang, Record<string, string>> = {
  ta: { today: 'இன்னைக்கு', yesterday: 'நேத்து', week: 'இந்த வாரம்', month: 'இந்த மாசம்' },
  en: { today: 'today', yesterday: 'yesterday', week: 'this week', month: 'this month' },
};
export const periodText = (p: string, lang: Lang) => PERIOD_TEXT[lang][p] ?? p;

function withBalance(f: Facts, balancePaise: number, lang: Lang) {
  if (balancePaise > 0) f.balance = money(balancePaise, lang, 'what the customer owes now, in total');
  else if (balancePaise < 0) f.advance = money(balancePaise, lang, 'paid in advance (owes nothing)');
}

/** "When did Ravi last pay?" — null when there is nothing to say (the fixed reply covers it). */
export function planLastPayment(name: string, line: { amount_paise: number; created_at: string; applies_to_note: string | null } | null, balancePaise: number, lang: Lang): ReplyPlan | null {
  if (!line) return null;
  const f: Facts = { name: text(name, 'the customer') };
  f.pay_amount = money(line.amount_paise, lang, 'their last payment');
  f.pay_date = day(line.created_at, lang, 'date of their last payment');
  if (line.applies_to_note) f.pay_for = text(line.applies_to_note, 'what the last payment was towards');
  withBalance(f, balancePaise, lang);
  return { facts: f, must: [['pay_amount'], ['pay_date']],
    focus: '- Say when ({pay_date}) and how much ({pay_amount}) the customer last paid. Then, if there is {balance}, what they still owe.' };
}

/** "When did Ravi last buy milk?" */
export function planLastPurchase(name: string, item: string | null, line: { amount_paise: number; created_at: string; note: string | null } | null, balancePaise: number, lang: Lang): ReplyPlan | null {
  if (!line) return null;
  const goods = lang === 'ta' ? 'சாமான்' : 'goods';
  const f: Facts = { name: text(name, 'the customer'), item: text(line.note?.trim() || item || goods, 'what they bought last time') };
  f.buy_amount = money(line.amount_paise, lang, 'price of that purchase');
  f.buy_date = day(line.created_at, lang, 'date of that purchase');
  withBalance(f, balancePaise, lang);
  return { facts: f, must: [['buy_date']],
    focus: '- Say when ({buy_date}) the customer last took {item} on credit and for how much ({buy_amount}). Then, if there is {balance}, what they owe now.' };
}

/** "How much did Ravi buy / pay this month?" */
export function planPeriod(name: string, period: string, takenPaise: number, paidPaise: number, balancePaise: number, lang: Lang): ReplyPlan {
  const f: Facts = { name: text(name, 'the customer'), period: text(periodText(period, lang), 'the time asked about') };
  f.taken = takenPaise > 0 ? money(takenPaise, lang, 'taken on credit in that time') : text(lang === 'ta' ? 'எதுவும் இல்லை' : 'nothing', 'nothing taken in that time');
  f.paid = paidPaise > 0 ? money(paidPaise, lang, 'paid in that time') : text(lang === 'ta' ? 'எதுவும் இல்லை' : 'nothing', 'nothing paid in that time');
  withBalance(f, balancePaise, lang);
  return { facts: f, must: [['taken', 'paid']],
    focus: '- Say what the customer took ({taken}) and paid ({paid}) in {period}. Then, if there is {balance}, what they owe in total now.' };
}

/** "Who owes the most?" */
export function planTopDebtors(top: Array<{ name: string; phone?: string | null; balance_paise: number }>, count: number, totalPaise: number, lang: Lang): ReplyPlan | null {
  if (!top.length) return null;
  // Two people with the same name: say whose number ("Ravi anna (…3210)").
  const label = (d: { name: string; phone?: string | null }) =>
    top.filter((x) => x.name.toLowerCase() === d.name.toLowerCase()).length > 1 && d.phone ? `${d.name} (…${d.phone.slice(-4)})` : d.name;
  const f: Facts = {
    count: text(String(count), 'how many customers owe money'),
    total: money(totalPaise, lang, 'total owed by all customers'),
  };
  top.slice(0, 3).forEach((d, i) => {
    f[`cust${i + 1}`] = text(label(d), `customer owing the ${['most', 'second most', 'third most'][i]}`);
    f[`cust${i + 1}_balance`] = money(d.balance_paise, lang, `what {cust${i + 1}} owes`);
  });
  return { facts: f, must: [['cust1'], ['cust1_balance']],
    focus: '- Say who owes the most ({cust1}, {cust1_balance}), then the next one or two, then that {count} customers owe {total} in all.' };
}

/** "How much came in today?" */
export function planCollection(period: string, paidPaise: number, payments: number, takenPaise: number, lang: Lang): ReplyPlan {
  const f: Facts = { period: text(periodText(period, lang), 'the time asked about') };
  f.collected = paidPaise > 0 ? money(paidPaise, lang, 'money received from customers in that time') : text(lang === 'ta' ? 'எதுவும் வரல' : 'nothing', 'nothing received');
  f.payments = text(String(payments), 'how many payments');
  f.given = takenPaise > 0 ? money(takenPaise, lang, 'new credit given in that time') : text(lang === 'ta' ? 'எதுவும் இல்லை' : 'none', 'no new credit given');
  return { facts: f, must: [['collected']],
    focus: '- Say how much was received ({collected}) in {period} and from how many payments ({payments}); then the new credit given ({given}).' };
}
