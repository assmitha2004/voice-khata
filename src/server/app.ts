import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod/v4';
import type { DB } from '../db.ts';
import { MoneyError, formatPaise, MAX_ENTRY_PAISE } from '../money.ts';
import {
  LedgerError, addCustomer, updateCustomer, getCustomer, listCustomers, recordEntry, reverseEntry,
  getBalancePaise, getStatementByToken, getAccountSummary, getBill, getCredits, findRecentSame,
  type Shop, type Customer, type Entry, type Bill, type OpenCredit,
} from '../ledger.ts';
import { createShopWithToken, shopForToken } from '../auth.ts';
import { draftFromSpeech, applyLedgerContext, type CreditOption, type LocalModel, type GroqModel } from '../parse/index.ts';
import { smartReplyFor, factsFor, planLastPayment, planLastPurchase, planPeriod, planTopDebtors, planCollection, type ReplyPlan } from '../parse/reply.ts';
import { pickByPhone, moneyScan } from '../parse/phone.ts';
import { SHOP_ASKS, ASKS, PERIODS, type Ask, type Period } from '../parse/asks.ts';
import { lastPayment, lastPurchase, periodTotals, topDebtors, type LedgerLine } from '../queries.ts';
import { customersCsv, entriesCsv, shopExport } from '../export.ts';
import { istDate } from '../backup.ts';
import { upiPayLink } from '../upi.ts';
import { TtsError, MAX_SPEAK_CHARS, type Speaker } from './tts.ts';
import { SttError, localTranscriber, loudestRms, MIN_SPEECH_RMS, type Transcriber } from './stt.ts';

export interface AppOptions {
  db: DB;
  /** Anthropic client; null means drafts use the offline rules only. */
  anthropic?: Anthropic | null;
  /** Claude model for drafts (default claude-opus-5-5). */
  claudeModel?: string;
  /** Free hosted model on Groq, used when there is no Claude client. */
  groqModel?: GroqModel | null;
  /** Free local model via Ollama, used when there is no Claude client and no Groq key. */
  localModel?: LocalModel | null;
  /** Public base URL used to build customer share links, e.g. https://khata.example.in */
  publicUrl?: string;
  /** When the public demo shop is seeded, its key — offered by GET /api/demo so the app can show a Try the demo button. */
  demoToken?: string | null;
  /** Max draft requests per shop per minute (AI cost guard). */
  draftsPerMinute?: number;
  /** Server speech-to-text (Sarvam or local IndicConformer, see stt.ts). Unset: the browser's own speech recognition is used. */
  transcriber?: Transcriber | null;
  /** Shortcut for transcriber = localTranscriber(sttUrl): the stt/server.py service, e.g. http://127.0.0.1:8765. */
  sttUrl?: string | null;
  /** Max transcriptions per shop per minute. */
  transcribesPerMinute?: number;
  /** Server text-to-speech (Sarvam Bulbul, see tts.ts). Unset: the phone's own voice reads replies. */
  speaker?: Speaker | null;
  /** Max read-alouds per shop per minute. */
  speaksPerMinute?: number;
  log?: (msg: string) => void;
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message); this.status = status; this.code = code; this.extra = extra;
  }
}

const MAX_BODY = 16 * 1024;
/** 30 s of 16 kHz mono 16-bit WAV, plus header. */
const MAX_AUDIO = 44 + 16000 * 2 * 30;

// ---------- request bodies (validated, unknown keys rejected) ----------

const IdemKey = z.string().min(8).max(128);
const Bodies = {
  createShop: z.strictObject({ name: z.string().min(1).max(100), upiVpa: z.string().max(256).nullish() }),
  addCustomer: z.strictObject({ name: z.string().min(1).max(100), phone: z.string().max(20).nullish() }),
  updateCustomer: z.strictObject({ phone: z.string().max(20).nullish() }),
  speak: z.strictObject({ text: z.string().trim().min(1).max(MAX_SPEAK_CHARS), lang: z.enum(['ta', 'en']), pace: z.number().min(0.5).max(1.5).optional() }),
  pickByPhone: z.strictObject({ candidateIds: z.array(z.number().int().positive()).min(1).max(20), spoken: z.string().min(1).max(300) }),
  draft: z.strictObject({ transcript: z.string().min(1).max(500) }),
  amounts: z.strictObject({ text: z.string().min(1).max(300) }),
  reply: z.strictObject({
    customerId: z.number().int().positive().nullish(), transcript: z.string().min(1).max(500), lang: z.enum(['ta', 'en']),
    ask: z.enum(ASKS).nullish(), period: z.enum(PERIODS).nullish(), item: z.string().max(100).nullish(),
  }),
  entry: z.strictObject({
    customerId: z.number().int().positive(),
    kind: z.enum(['credit', 'payment']),
    amountPaise: z.number().int().positive().max(MAX_ENTRY_PAISE),
    note: z.string().max(200).nullish(),
    source: z.enum(['voice', 'manual']),
    transcript: z.string().max(500).nullish(),
    idempotencyKey: IdemKey,
    appliesToEntryId: z.number().int().positive().nullish(),
  }),
  reverse: z.strictObject({ idempotencyKey: IdemKey, note: z.string().max(200).nullish() }),
};

// ---------- response shapes (never leak token hashes etc.) ----------

const shopOut = (s: Shop) => ({ id: s.id, name: s.name, upiVpa: s.upi_vpa, createdAt: s.created_at });

function entryOut(e: Entry) {
  return {
    id: e.id, customerId: e.customer_id, kind: e.kind, amountPaise: e.amount_paise,
    amountDisplay: formatPaise(e.amount_paise), note: e.note, reversesEntryId: e.reverses_entry_id,
    source: e.source, createdAt: e.created_at, appliesToEntryId: e.applies_to_entry_id ?? null,
  };
}

const creditOut = (c: OpenCredit): CreditOption => ({
  id: c.id, amountPaise: c.amount_paise, note: c.note, createdAt: c.created_at, remainingPaise: c.remaining_paise,
});

/** The bill: every number is ledger arithmetic. Lines oldest first. */
function billOut(b: Bill) {
  return {
    openingPaise: b.opening_paise, takenPaise: b.taken_paise, paidPaise: b.paid_paise,
    balancePaise: b.balance_paise, balanceDisplay: formatPaise(b.balance_paise),
    lines: b.lines.map((l) => ({
      id: l.id, kind: l.kind, amountPaise: l.amount_paise, note: l.note, createdAt: l.created_at,
      paidTowardsPaise: l.paid_towards_paise,
      appliesTo: l.applies_to && { id: l.applies_to.id, amountPaise: l.applies_to.amount_paise, note: l.applies_to.note, createdAt: l.applies_to.created_at },
    })),
  };
}

// ---------- app ----------

export function createApp(opts: AppOptions) {
  const { db } = opts;
  const log = opts.log ?? ((m: string) => console.log(m));
  const publicUrl = (opts.publicUrl ?? '').replace(/\/$/, '');
  const shareUrl = (token: string) => `${publicUrl}/c/${token}`;
  const limiter = rateLimiter(opts.draftsPerMinute ?? 30);
  const sttLimiter = rateLimiter(opts.transcribesPerMinute ?? 30);
  const ttsLimiter = rateLimiter(opts.speaksPerMinute ?? 60);
  const speaker = opts.speaker ?? null;
  const transcriber = opts.transcriber ?? (opts.sttUrl ? localTranscriber(opts.sttUrl, log) : null);
  const sttErrors = {
    unavailable: [503, 'STT_UNAVAILABLE'], bad_audio: [400, 'BAD_AUDIO'], rate_limited: [429, 'RATE_LIMITED'], failed: [502, 'STT_FAILED'],
  } as const;

  const customerOut = (c: Customer & { balance_paise?: number; last_entry_at?: string | null }) => {
    const balance = c.balance_paise ?? getBalancePaise(db, c.id);
    return {
      id: c.id, name: c.name, phone: c.phone, balancePaise: balance, balanceDisplay: formatPaise(balance),
      lastEntryAt: c.last_entry_at ?? null, shareUrl: shareUrl(c.share_token), createdAt: c.created_at,
    };
  };

  type Handler = (ctx: { req: IncomingMessage; params: string[]; body: unknown; shop: Shop | null }) => Promise<[number, unknown]> | [number, unknown];
  const routes: Array<{ method: string; path: RegExp; auth: boolean; body?: boolean; handler: Handler }> = [];
  const route = (method: string, path: RegExp, auth: boolean, handler: Handler, body = method === 'POST') =>
    routes.push({ method, path, auth, body, handler });
  const parse = <T>(schema: z.ZodType<T>, body: unknown): T => {
    const r = schema.safeParse(body);
    if (!r.success) throw new HttpError(400, 'INVALID_INPUT', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
    return r.data;
  };
  const lineOut = (l: LedgerLine | null) => l && {
    id: l.id, kind: l.kind, amountPaise: l.amount_paise, note: l.note, at: l.created_at, appliesToNote: l.applies_to_note,
  };
  /** The answer to a menu question about one customer (null for the plain balance question: the bill answers it). */
  const customerAskOut = (shopId: number, customerId: number, ask: Ask, period: Period | null, item: string | null) => {
    if (ask === 'last_payment') return { lastPayment: lineOut(lastPayment(db, shopId, customerId)) };
    if (ask === 'last_purchase') return { item, lastPurchase: lineOut(lastPurchase(db, shopId, customerId, item)) };
    if (ask === 'period') {
      const p = periodTotals(db, shopId, customerId, period ?? 'month');
      return { period: period ?? 'month', from: p.from, takenPaise: p.taken_paise, paidPaise: p.paid_paise, lines: p.lines.slice(-20).map(lineOut) };
    }
    return null;
  };
  const shopAskOut = (shopId: number, ask: Ask, period: Period) => {
    if (ask === 'top_debtors') {
      const t = topDebtors(db, shopId, 5);
      return { top: t.top.map((d) => ({ customer: { id: d.id, name: d.name, phone: d.phone }, balancePaise: d.balance_paise })), count: t.count, totalPaise: t.total_paise };
    }
    const p = periodTotals(db, shopId, null, period);
    return {
      period, from: p.from, paidPaise: p.paid_paise, takenPaise: p.taken_paise, payments: p.payments, credits: p.credits,
      lines: p.lines.filter((l) => l.kind === 'payment').slice(-20).reverse()
        .map((l) => ({ ...lineOut(l), customerName: (l as any).customer_name as string, customerId: (l as any).customer_id as number })),
    };
  };

  const customerOf = (shop: Shop, idParam: string) => {
    const c = getCustomer(db, shop.id, Number(idParam));
    if (!c) throw new HttpError(404, 'NOT_FOUND', 'customer not found');
    return c;
  };

  route('GET', /^\/health$/, false, () => [200, { ok: true }]);

  // The ready-made demo shop, for anyone opening the public link. 404 when no demo is seeded,
  // which is the case for a real shopkeeper's own install.
  route('GET', /^\/api\/demo$/, false, () => (opts.demoToken
    ? [200, { token: opts.demoToken }]
    : [404, { error: { code: 'NO_DEMO', message: 'no demo shop on this server' } }]));

  // Shop signup. Returns the secret token ONCE; the app stores it on the phone.
  route('POST', /^\/api\/shops$/, false, ({ body }) => {
    const b = parse(Bodies.createShop, body);
    const { shop, token } = createShopWithToken(db, b);
    return [201, { shop: shopOut(shop), token }];
  });

  route('GET', /^\/api\/shop$/, true, ({ shop }) =>
    [200, { shop: shopOut(shop!), features: { serverSpeech: transcriber !== null, serverVoice: speaker !== null, smartReplies: !!(opts.anthropic || opts.groqModel || opts.localModel) } }]);

  // The shopkeeper started speaking: open the line to the speech service now, while they talk.
  route('POST', /^\/api\/transcribe\/warm$/, true, () => { transcriber?.warm?.(); speaker?.warm?.(); return [200, { ok: true }]; }, false);

  // Audio -> text (Sarvam or IndicConformer). The audio is passed through and never stored or logged.
  // The shop's customer names go along as hints so the service spells them right.
  route('POST', /^\/api\/transcribe$/, true, async ({ req, shop }) => {
    if (!transcriber) throw new HttpError(503, 'STT_UNAVAILABLE', 'server speech recognition is not set up');
    if (!sttLimiter(shop!.id)) throw new HttpError(429, 'RATE_LIMITED', 'too many recordings, wait a moment');
    const audio = await readBody(req, ['audio/wav', 'audio/x-wav'], MAX_AUDIO);
    // Silence or near-silence: don't send it (the service would invent words, e.g. a customer's name).
    if (loudestRms(new Uint8Array(audio)) < MIN_SPEECH_RMS) throw new HttpError(400, 'BAD_AUDIO', 'heard nothing, speak closer to the phone');
    // Saying a phone number: no name hints (they could bend digits into a customer's name).
    const forPhone = new URL(req.url ?? '/', 'http://x').searchParams.get('for') === 'phone';
    const hints = forPhone ? [] : listCustomers(db, shop!.id).map((c) => c.name);
    let text: string;
    try {
      text = await transcriber.transcribe(new Uint8Array(audio), hints);
    } catch (e) {
      if (!(e instanceof SttError)) throw e;
      const [status, code] = sttErrors[e.kind];
      throw new HttpError(status, code, e.message);
    }
    return [200, { transcript: text.normalize('NFC').trim().slice(0, 500) }];
  }, false);

  // Text -> natural Tamil/English voice (Sarvam). The phone falls back to its own voice if this fails.
  route('POST', /^\/api\/speak$/, true, async ({ shop, body }) => {
    if (!speaker) throw new HttpError(503, 'TTS_UNAVAILABLE', 'server voice is not set up');
    if (!ttsLimiter(shop!.id)) throw new HttpError(429, 'RATE_LIMITED', 'too many read-alouds, wait a moment');
    const b = parse(Bodies.speak, body);
    try {
      return [200, new AudioReply(await speaker.speak(b.text.normalize('NFC'), b.lang, b.pace), 'audio/mpeg')];
    } catch (e) {
      if (e instanceof TtsError) throw new HttpError(502, 'TTS_FAILED', e.message);
      throw e;
    }
  });

  route('GET', /^\/api\/customers$/, true, ({ shop }) =>
    [200, { customers: listCustomers(db, shop!.id).map(customerOut) }]);

  route('POST', /^\/api\/customers$/, true, ({ shop, body }) => {
    const b = parse(Bodies.addCustomer, body);
    // The mobile number is required and unique in the shop (checked in the ledger): it tells customers apart.
    return [201, { customer: customerOut(addCustomer(db, shop!.id, b)) }];
  });

  route('PATCH', /^\/api\/customers\/(\d+)$/, true, ({ shop, params, body }) => {
    const b = parse(Bodies.updateCustomer, body);
    return [200, { customer: customerOut(updateCustomer(db, shop!.id, Number(params[0]), b)) }];
  }, true);

  // "Which Ravi anna?" answered with their mobile number, or its last 4+ digits (spoken or typed).
  route('POST', /^\/api\/customers\/pick$/, true, ({ shop, body }) => {
    const b = parse(Bodies.pickByPhone, body);
    const candidates = b.candidateIds.map((id) => getCustomer(db, shop!.id, id)).filter((c): c is Customer => !!c)
      .map((c) => ({ id: c.id, name: c.name, phone: c.phone }));
    if (!candidates.length) throw new HttpError(404, 'NOT_FOUND', 'customers not found');
    const hits = pickByPhone(b.spoken, candidates);
    return [200, hits.length === 1 ? { status: 'matched', customer: hits[0] }
      : hits.length > 1 ? { status: 'uncertain', candidates: hits } : { status: 'none' }];
  });

  // ---------- the shop's own data, to keep or open in Excel ----------
  const stamp = () => istDate();
  const shopSlug = (s: Shop) => s.name.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'shop';
  route('GET', /^\/api\/export\/(customers|entries)\.csv$/, true, ({ shop, params }) => {
    const csv = params[0] === 'customers' ? customersCsv(db, shop!.id) : entriesCsv(db, shop!.id);
    return [200, new FileReply(csv, 'text/csv; charset=utf-8', `${shopSlug(shop!)}-${params[0]}-${stamp()}.csv`)];
  });
  route('GET', /^\/api\/export\/backup\.json$/, true, ({ shop }) =>
    [200, new FileReply(JSON.stringify(shopExport(db, shop!.id), null, 1), 'application/json; charset=utf-8', `${shopSlug(shop!)}-backup-${stamp()}.json`)]);

  route('GET', /^\/api\/customers\/(\d+)\/bill$/, true, ({ shop, params }) => {
    const c = customerOf(shop!, params[0]!);
    return [200, { customer: customerOut(c), bill: billOut(getBill(db, shop!.id, c.id)) }];
  });

  // For the draft card after the shopkeeper picks a customer: what a payment could be towards,
  // and entries saved in the last few minutes (to warn about saying the same thing twice).
  route('GET', /^\/api\/customers\/(\d+)\/recent$/, true, ({ shop, params }) => {
    const c = customerOf(shop!, params[0]!);
    const recent = db.prepare(`
      SELECT e.* FROM entries e WHERE e.customer_id = ? AND e.kind IN ('credit', 'payment')
        AND e.created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-15 minutes')
        AND NOT EXISTS (SELECT 1 FROM entries r WHERE r.reverses_entry_id = e.id)
      ORDER BY e.id DESC`).all(c.id) as unknown as Entry[];
    return [200, {
      credits: getCredits(db, shop!.id, c.id).map(creditOut), recent: recent.map(entryOut),
      balancePaise: getBalancePaise(db, c.id), bill: billOut(getBill(db, shop!.id, c.id)),
    }];
  });

  route('GET', /^\/api\/customers\/(\d+)$/, true, ({ shop, params }) => {
    const c = customerOf(shop!, params[0]!);
    const st = getStatementByToken(db, c.share_token)!;
    return [200, {
      customer: customerOut(c),
      entries: st.entries.map((e) => ({ ...entryOut(e), transcript: e.transcript, reversed: e.reversed,
        runningBalancePaise: e.running_balance_paise })),
    }];
  });

  // Smart reply for an answer already shown: the AI words it, the ledger fills every number.
  // Slow on a local model (seconds), so the app shows the fixed reply first and swaps this in.
  route('POST', /^\/api\/replies$/, true, async ({ shop, body }) => {
    const b = parse(Bodies.reply, body);
    const ask = b.ask ?? 'balance';
    if (!opts.anthropic && !opts.groqModel && !opts.localModel) return [200, { reply: null, why: 'no AI model set up' }];
    let plan: ReplyPlan | null;
    if (SHOP_ASKS.has(ask)) {
      if (ask === 'top_debtors') {
        const t = topDebtors(db, shop!.id, 5);
        plan = planTopDebtors(t.top, t.count, t.total_paise, b.lang);
      } else {
        const p = periodTotals(db, shop!.id, null, b.period ?? 'today');
        plan = planCollection(b.period ?? 'today', p.paid_paise, p.payments, p.taken_paise, b.lang);
      }
    } else {
      if (!b.customerId) throw new HttpError(400, 'BAD_REQUEST', 'customerId is needed for this question');
      const c = customerOf(shop!, String(b.customerId));
      const bal = getBalancePaise(db, c.id);
      plan = ask === 'last_payment' ? planLastPayment(c.name, lastPayment(db, shop!.id, c.id), bal, b.lang)
        : ask === 'last_purchase' ? planLastPurchase(c.name, b.item ?? null, lastPurchase(db, shop!.id, c.id, b.item), bal, b.lang)
        : ask === 'period' ? (() => { const p = periodTotals(db, shop!.id, c.id, b.period ?? 'month'); return planPeriod(c.name, b.period ?? 'month', p.taken_paise, p.paid_paise, bal, b.lang); })()
        : { facts: factsFor(c.name, getBill(db, shop!.id, c.id), b.lang) };
    }
    if (!plan) return [200, { reply: null, why: 'nothing to say beyond the fixed reply' }];
    if (!limiter(shop!.id)) throw new HttpError(429, 'RATE_LIMITED', 'too many requests, wait a moment');
    const r = await smartReplyFor(b.transcript, plan, b.lang, {
      client: opts.anthropic ?? null, model: opts.claudeModel, groq: opts.groqModel ?? null, local: opts.localModel ?? null,
      onUsage: (u) => log(`reply: ${u.model} ${u.ms} ms`),
    });
    if (!r.ok) { log(`reply: kept the fixed reply (${r.why})`); return [200, { reply: null, why: r.why }]; }
    return [200, { reply: { text: r.text, speech: r.speech } }];
  });

  // Speech -> draft. Nothing is saved here; the app shows the draft and the shopkeeper confirms.
  // Voice follow-ups: "how much?" -> "80 rupees", or a correction at confirm ("illa, 90"). Our number
  // scanner only (no AI): fast, and the amount is always words actually said. Quantities ("2 kg") and
  // phone numbers are not money.
  route('POST', /^\/api\/amounts$/, true, ({ body }) => {
    const b = parse(Bodies.amounts, body);
    const scan = moneyScan(b.text.normalize('NFC'));
    const money = scan.amounts.filter((a) => !a.unitFollows);
    const marked = money.filter((a) => a.currencyMarked);
    const best = marked.length === 1 ? marked[0] : money.length === 1 ? money[0] : null;
    return [200, {
      amount: best && { paise: best.paise, text: best.text },
      options: money.map((a) => ({ paise: a.paise, text: a.text })),
      unclear: scan.unclear.length > 0,
    }];
  });

  route('POST', /^\/api\/drafts$/, true, async ({ shop, body }) => {
    const b = parse(Bodies.draft, body);
    if (!limiter(shop!.id)) throw new HttpError(429, 'RATE_LIMITED', 'too many drafts, wait a moment');
    const customers = listCustomers(db, shop!.id).map((c) => ({ id: c.id, name: c.name, phone: c.phone }));
    let draft = await draftFromSpeech(b.transcript, customers, {
      client: opts.anthropic ?? null,
      model: opts.claudeModel,
      groq: opts.groqModel ?? null,
      local: opts.localModel ?? null,
      onAiError: (e) => log(`draft: AI extractor failed, used rules: ${String(e)}`),
    });
    // Shop-wide questions: who owes most, money collected today. No customer needed.
    if (draft.intent === 'question' && draft.ask && SHOP_ASKS.has(draft.ask)) {
      return [200, { answer: {
        mode: 'question', ask: draft.ask, period: draft.period ?? 'today', transcript: draft.transcript,
        spokenName: null, spokenPhone: null, status: 'matched', accounts: [],
        shop: shopAskOut(shop!.id, draft.ask, draft.period ?? 'today'), extractor: draft.extractor,
      } }];
    }
    if (draft.intent === 'question' || draft.intent === 'bill') {
      // Answer from the ledger. The AI only said who was asked about; every number here comes from the DB.
      const { match, candidates, spokenName, spokenPhone } = draft.customer;
      const ask = draft.intent === 'question' ? draft.ask ?? 'balance' : 'balance';
      const people = match ? [match] : candidates;
      return [200, { answer: {
        mode: draft.intent,
        ask, period: draft.period, item: draft.item,
        transcript: draft.transcript,
        spokenName,
        spokenPhone,
        status: match ? 'matched' : candidates.length ? 'uncertain' : spokenName ? 'not_found' : 'no_name',
        accounts: people.map((c) => {
          const s = getAccountSummary(db, shop!.id, c.id);
          const full = getCustomer(db, shop!.id, c.id)!;
          return {
            customer: { id: c.id, name: c.name, phone: full.phone, shareUrl: shareUrl(full.share_token) },
            bill: billOut(getBill(db, shop!.id, c.id)),
            balancePaise: s.balance_paise,
            creditTotalPaise: s.credit_total_paise,
            paidTotalPaise: s.paid_total_paise,
            lastPayment: s.last_payment && { amountPaise: s.last_payment.amount_paise, at: s.last_payment.created_at },
            lastCredit: s.last_credit && { amountPaise: s.last_credit.amount_paise, note: s.last_credit.note, at: s.last_credit.created_at },
            asked: customerAskOut(shop!.id, c.id, ask, draft.period, draft.item),
          };
        }),
        extractor: draft.extractor,
      } }];
    }
    const who = draft.customer.match;
    if (who) {
      draft = applyLedgerContext(draft, {
        credits: getCredits(db, shop!.id, who.id).map(creditOut),
        balancePaise: getBalancePaise(db, who.id),
        recentSame: (kind, amountPaise) => {
          const e = findRecentSame(db, shop!.id, who.id, kind, amountPaise);
          return e ? { id: e.id, createdAt: e.created_at, note: e.note } : null;
        },
      });
    }
    // "Paid everything": send the bill it clears, so the card can show and read it.
    const bill = who && draft.wholeBalance ? billOut(getBill(db, shop!.id, who.id)) : null;
    return [200, { draft: { ...draft, bill, amountDisplay: draft.amountPaise === null ? null : formatPaise(draft.amountPaise) } }];
  });

  // Confirm tap. Idempotent: the same idempotencyKey never saves twice.
  route('POST', /^\/api\/entries$/, true, ({ shop, body }) => {
    const b = parse(Bodies.entry, body);
    const { entry, duplicate } = recordEntry(db, { shopId: shop!.id, ...b });
    const balance = getBalancePaise(db, entry.customer_id);
    return [duplicate ? 200 : 201, { entry: entryOut(entry), duplicate, balancePaise: balance, balanceDisplay: formatPaise(balance) }];
  });

  route('POST', /^\/api\/entries\/(\d+)\/reverse$/, true, ({ shop, params, body }) => {
    const b = parse(Bodies.reverse, body);
    const { entry, duplicate } = reverseEntry(db, { shopId: shop!.id, entryId: Number(params[0]), ...b });
    const balance = getBalancePaise(db, entry.customer_id);
    return [duplicate ? 200 : 201, { entry: entryOut(entry), duplicate, balancePaise: balance, balanceDisplay: formatPaise(balance) }];
  });

  // Customer's private link. No login: the unguessable token IS the access.
  route('GET', /^\/api\/public\/([A-Za-z0-9_-]{22})$/, false, ({ params }) => {
    const st = getStatementByToken(db, params[0]!);
    if (!st) throw new HttpError(404, 'NOT_FOUND', 'link not found');
    const due = st.balance_paise;
    return [200, {
      shop: { name: st.shop.name },
      customer: { name: st.customer.name },
      balancePaise: due,
      balanceDisplay: formatPaise(due),
      upiLink: st.shop.upi_vpa && due > 0
        ? upiPayLink({ vpa: st.shop.upi_vpa, payeeName: st.shop.name, amountPaise: due, note: `Khata ${st.customer.name}` })
        : null,
      entries: st.entries.map((e) => ({
        id: e.id, kind: e.kind, amountPaise: e.amount_paise, amountDisplay: formatPaise(e.amount_paise),
        note: e.note, reversesEntryId: e.reverses_entry_id, reversed: e.reversed,
        runningBalancePaise: e.running_balance_paise, createdAt: e.created_at,
      })),
    }];
  });

  // ---------- dispatcher ----------

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now();
    let status = 500;
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      if ((req.method === 'GET' || req.method === 'HEAD') && STATIC[url.pathname]) {
        status = await serveStatic(res, STATIC[url.pathname]!, req.method === 'HEAD');
        return;
      }
      let pathMatched = false;
      for (const r of routes) {
        const m = r.path.exec(url.pathname);
        if (!m) continue;
        pathMatched = true;
        if (r.method !== req.method) continue;

        let shop: Shop | null = null;
        if (r.auth) {
          const h = req.headers.authorization ?? '';
          shop = (h.startsWith('Bearer ') && shopForToken(db, h.slice(7))) || null;
          if (!shop) throw new HttpError(401, 'UNAUTHORIZED', 'missing or invalid shop token');
        }
        const body = r.body ? await readJson(req) : undefined;
        const [s, payload] = await r.handler({ req, params: m.slice(1), body, shop });
        status = s;
        return send(res, s, payload, url.pathname.startsWith('/api/public/'));
      }
      throw pathMatched ? new HttpError(405, 'METHOD_NOT_ALLOWED', 'method not allowed') : new HttpError(404, 'NOT_FOUND', 'no such endpoint');
    } catch (err) {
      const e = toHttpError(err);
      status = e.status;
      if (e.status >= 500) log(`error: ${err instanceof Error ? err.stack : String(err)}`);
      send(res, e.status, { error: { code: e.code, message: e.message, ...e.extra } });
    } finally {
      log(`${req.method} ${req.url?.replace(/\/(c|api\/public)\/[^/?]+/, '/$1/<token>')} ${status} ${Date.now() - started}ms`);
    }
  };
}

// ---------- static files (fixed whitelist: no path traversal possible) ----------

const PUBLIC_DIR = new URL('../../public/', import.meta.url);
const STATIC: Record<string, string> = {
  '/': 'index.html',
  '/app.js': 'app.js',
  '/lib.js': 'lib.js',
  '/recorder.js': 'recorder.js',
  '/pin.js': 'pin.js',
  '/i18n.js': 'i18n.js',
  '/style.css': 'style.css',
  '/manifest.webmanifest': 'manifest.webmanifest',
  '/icon.svg': 'icon.svg',
};
const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  webmanifest: 'application/manifest+json', svg: 'image/svg+xml',
};
const PAGE_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

async function serveStatic(res: ServerResponse, file: string, headOnly: boolean): Promise<number> {
  const body = await readFile(new URL(file, PUBLIC_DIR));
  res.writeHead(200, {
    'Content-Type': MIME[file.split('.').pop()!] ?? 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': 'no-cache', // always revalidate so shops get fixes immediately
    ...PAGE_HEADERS,
  });
  res.end(headOnly ? undefined : body);
  return 200;
}

// ---------- helpers ----------

function toHttpError(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof MoneyError) return new HttpError(400, err.code, err.message);
  if (err instanceof LedgerError) {
    const status = { NOT_FOUND: 404, INVALID_INPUT: 400, PHONE_REQUIRED: 400, PHONE_INVALID: 400, PHONE_TAKEN: 409, IDEMPOTENCY_CONFLICT: 409, ALREADY_REVERSED: 409 }[err.code];
    return new HttpError(status, err.code, err.message, err.customerIds.length ? { customerIds: err.customerIds } : {});
  }
  return new HttpError(500, 'INTERNAL', 'something went wrong');
}

async function readBody(req: IncomingMessage, types: string[], max: number): Promise<Buffer> {
  const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
  if (!types.includes(type)) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', `send ${types[0]}`);
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new HttpError(413, 'TOO_LARGE', 'request body too large');
    chunks.push(chunk as Buffer);
  }
  if (!size) throw new HttpError(400, 'EMPTY_BODY', 'no audio sent');
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const type = req.headers['content-type'] ?? '';
  if (!type.startsWith('application/json')) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'send JSON with Content-Type: application/json');
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, 'TOO_LARGE', 'request body too large');
    chunks.push(chunk as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'INVALID_JSON', 'body is not valid JSON'); }
}

/** A file to download (CSV, backup) instead of a JSON reply. */
export class FileReply {
  readonly body: string; readonly type: string; readonly filename: string;
  constructor(body: string, type: string, filename: string) { this.body = body; this.type = type; this.filename = filename; }
}

export class AudioReply {
  readonly body: Uint8Array; readonly type: string;
  constructor(body: Uint8Array, type: string) { this.body = body; this.type = type; }
}

function send(res: ServerResponse, status: number, payload: unknown, isPublic = false): void {
  if (res.headersSent) return;
  if (payload instanceof AudioReply) {
    res.writeHead(status, {
      'Content-Type': payload.type,
      'Content-Length': payload.body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(payload.body);
    return;
  }
  if (payload instanceof FileReply) {
    const buf = Buffer.from(payload.body, 'utf8');
    res.writeHead(status, {
      'Content-Type': payload.type,
      'Content-Length': buf.length,
      'Content-Disposition': `attachment; filename="${payload.filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buf);
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(isPublic ? { 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' } : {}),
  });
  res.end(body);
}

/** Simple per-shop token bucket. */
function rateLimiter(perMinute: number) {
  const buckets = new Map<number, { tokens: number; at: number }>();
  return (shopId: number): boolean => {
    const now = Date.now();
    const b = buckets.get(shopId) ?? { tokens: perMinute, at: now };
    b.tokens = Math.min(perMinute, b.tokens + ((now - b.at) / 60_000) * perMinute);
    b.at = now;
    if (b.tokens < 1) { buckets.set(shopId, b); return false; }
    b.tokens -= 1;
    buckets.set(shopId, b);
    return true;
  };
}
