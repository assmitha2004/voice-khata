import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { badRequest, notFound, parse } from '../../lib/http.js';
import { rupeesToPaise } from '../../lib/money.js';
import { requireShop } from '../auth/auth.js';
import { publish } from '../../realtime.js';
import { ownsMedia } from '../media/media.js';
import { recordEntry, reverseEntry, type EntryRow } from './ledger.js';

export const entryJson = (e: EntryRow) => ({
  id: e.id,
  customerId: e.customer_id,
  type: e.type,
  amountPaise: e.amount_paise,
  deltaPaise: e.delta_paise,
  items: e.items,
  note: e.note,
  source: e.source,
  transcript: e.transcript,
  voiceMediaId: e.voice_media_id,
  photoMediaId: e.photo_media_id,
  reversesId: e.reverses_id,
  occurredAt: e.occurred_at,
});

const key = z.string().trim().min(8).max(100);
const amount = z.union([z.string(), z.number()]).transform((v, ctx) => {
  const p = rupeesToPaise(v);
  if (p === null) { ctx.addIssue({ code: 'custom', message: 'Enter an amount like 250 or 250.50' }); return z.NEVER; }
  return p;
});
const createBody = z.object({
  customerId: z.string().uuid(),
  type: z.enum(['CREDIT', 'PAYMENT']),
  /** Rupees as typed: "250", "250.50", "₹1,250". */
  amount,
  items: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  note: z.string().trim().max(300).nullish(),
  occurredAt: z.coerce.date().optional(),
  /** Set when the entry came from the voice assistant. */
  source: z.enum(['TYPED', 'VOICE', 'PHOTO']).default('TYPED'),
  transcript: z.string().trim().max(500).nullish(),
  voiceMediaId: z.string().uuid().nullish(),
  photoMediaId: z.string().uuid().nullish(),
  idempotencyKey: key,
});
const reverseBody = z.object({ reason: z.string().trim().max(300).nullish(), idempotencyKey: key });

export const entriesRouter = Router();
entriesRouter.use(requireShop);

entriesRouter.post('/', async (req, res) => {
  const b = parse(createBody, req.body);
  if (b.occurredAt && b.occurredAt.getTime() > Date.now() + 5 * 60_000) throw badRequest('Entry date cannot be in the future');
  if (b.voiceMediaId && !(await ownsMedia(req.shopId!, b.voiceMediaId, 'VOICE'))) throw badRequest('Voice clip not found');
  if (b.photoMediaId && !(await ownsMedia(req.shopId!, b.photoMediaId, 'PHOTO'))) throw badRequest('Photo not found');
  const r = await recordEntry({
    shopId: req.shopId!, customerId: b.customerId, type: b.type, amountPaise: b.amount, items: b.items, note: b.note, occurredAt: b.occurredAt,
    source: b.source, transcript: b.transcript, voiceMediaId: b.voiceMediaId, photoMediaId: b.photoMediaId, idempotencyKey: b.idempotencyKey,
  });
  if (!r.replayed) publish(req.shopId!, { type: 'ledger', customerId: b.customerId });
  res.status(r.replayed ? 200 : 201).json({ entry: entryJson(r.entry), balancePaise: r.balancePaise, replayed: r.replayed });
});

entriesRouter.post('/:id/reverse', async (req, res) => {
  const id = parse(z.string().uuid(), req.params.id);
  const b = parse(reverseBody, req.body);
  const r = await reverseEntry(req.shopId!, id, b.idempotencyKey, b.reason);
  if (!r.replayed) publish(req.shopId!, { type: 'ledger', customerId: r.entry.customer_id });
  res.status(r.replayed ? 200 : 201).json({ entry: entryJson(r.entry), balancePaise: r.balancePaise, replayed: r.replayed });
});

/** Recent entries across all customers (the shop's day book). */
entriesRouter.get('/', async (req, res) => {
  const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: z.coerce.date().optional() }), req.query);
  const { rows } = await pool.query<EntryRow & { customer_name: string }>(
    `SELECT e.*, c.name AS customer_name FROM entries e JOIN customers c ON c.id = e.customer_id
     WHERE e.shop_id = $1 AND ($2::timestamptz IS NULL OR e.occurred_at < $2)
     ORDER BY e.occurred_at DESC, e.created_at DESC LIMIT $3`,
    [req.shopId, q.before ?? null, q.limit],
  );
  res.json({ entries: rows.map((r) => ({ ...entryJson(r), customerName: r.customer_name })) });
});

entriesRouter.get('/:id', async (req, res) => {
  const id = parse(z.string().uuid(), req.params.id);
  const { rows } = await pool.query<EntryRow>('SELECT * FROM entries WHERE id = $1 AND shop_id = $2', [id, req.shopId]);
  if (!rows[0]) throw notFound('Entry');
  res.json({ entry: entryJson(rows[0]) });
});
