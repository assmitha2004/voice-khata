import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { notFound, parse } from '../../lib/http.js';
import { matchCustomer, nameKey } from '../../lib/names.js';
import { normalizePhone, requireShop } from '../auth/auth.js';
import { entryJson } from '../entries/entries.routes.js';
import type { EntryRow } from '../entries/ledger.js';

export interface CustomerRow {
  id: string;
  shop_id: string;
  name: string;
  note: string | null;
  phone: string | null;
  public_token: string;
  balance_paise: number;
  created_at: Date;
  updated_at: Date;
  last_entry_at?: Date | null;
  oldest_unpaid_at?: Date | null;
}

export const customerJson = (c: CustomerRow) => ({
  id: c.id,
  name: c.name,
  note: c.note,
  phone: c.phone,
  balancePaise: c.balance_paise,
  publicToken: c.public_token,
  lastEntryAt: c.last_entry_at ?? null,
  /** When the oldest credit still unpaid was given (FIFO), for "pending for N days". */
  oldestUnpaidAt: c.oldest_unpaid_at ?? null,
  createdAt: c.created_at,
});

/**
 * Oldest unpaid credit, first-in-first-out: payments clear the oldest credits
 * first, so the earliest credit whose running total exceeds all payments made
 * is the one still owed. Computed per customer with a window function.
 */
const OLDEST_UNPAID = `
  (SELECT MIN(x.occurred_at) FROM (
     SELECT e.occurred_at,
            SUM(CASE WHEN e.delta_paise > 0 THEN e.delta_paise ELSE 0 END) OVER (ORDER BY e.occurred_at, e.created_at) AS credited_so_far,
            SUM(CASE WHEN e.delta_paise < 0 THEN -e.delta_paise ELSE 0 END) OVER () AS total_paid,
            e.delta_paise
     FROM entries e WHERE e.customer_id = c.id
   ) x WHERE x.delta_paise > 0 AND x.credited_so_far > x.total_paid AND c.balance_paise > 0)`;

const createBody = z.object({
  name: z.string().trim().min(1).max(80),
  note: z.string().trim().max(80).nullish(),
  phone: z.string().nullish().transform((v) => (v ? normalizePhone(v) ?? v.trim() : null)),
});
const updateBody = createBody.partial();
const listQuery = z.object({
  q: z.string().trim().max(80).optional(),
  sort: z.enum(['balance', 'name', 'recent']).default('balance'),
  owing: z.enum(['true', 'false']).optional(),
});

export const customersRouter = Router();
customersRouter.use(requireShop);

customersRouter.get('/', async (req, res) => {
  const q = parse(listQuery, req.query);
  const order = q.sort === 'name' ? 'c.name_key ASC' : q.sort === 'recent' ? 'last_entry_at DESC NULLS LAST' : 'c.balance_paise DESC, c.name_key ASC';
  const { rows } = await pool.query<CustomerRow>(
    `SELECT c.*,
            (SELECT MAX(e.occurred_at) FROM entries e WHERE e.customer_id = c.id) AS last_entry_at,
            ${OLDEST_UNPAID} AS oldest_unpaid_at
     FROM customers c
     WHERE c.shop_id = $1
       AND ($2::text IS NULL OR c.name_key LIKE '%' || $2 || '%')
       AND ($3::boolean IS NULL OR (c.balance_paise > 0) = $3)
     ORDER BY ${order} LIMIT 500`,
    [req.shopId, q.q ? nameKey(q.q) : null, q.owing === undefined ? null : q.owing === 'true'],
  );
  res.json({ customers: rows.map(customerJson) });
});

/** Which customer does a spoken/typed name mean? Used by voice entry and by "add customer" to warn about duplicates. */
customersRouter.get('/match', async (req, res) => {
  const { name } = parse(z.object({ name: z.string().trim().min(1).max(80) }), req.query);
  const { rows } = await pool.query<CustomerRow>('SELECT * FROM customers WHERE shop_id = $1', [req.shopId]);
  const m = matchCustomer(name, rows);
  res.json(m.kind === 'exact' ? { kind: m.kind, customer: customerJson(m.customer) } : m.kind === 'none' ? { kind: m.kind } : { kind: m.kind, options: m.options.map(customerJson) });
});

customersRouter.post('/', async (req, res) => {
  const b = parse(createBody, req.body);
  const { rows } = await pool.query<CustomerRow>(
    `INSERT INTO customers (shop_id, name, name_key, note, phone, public_token)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [req.shopId, b.name, nameKey(b.name), b.note ?? null, b.phone, randomBytes(18).toString('base64url')],
  );
  res.status(201).json({ customer: customerJson(rows[0]) });
});

customersRouter.get('/:id', async (req, res) => {
  const id = parse(z.string().uuid(), req.params.id);
  const { rows } = await pool.query<CustomerRow>(
    `SELECT c.*, ${OLDEST_UNPAID} AS oldest_unpaid_at FROM customers c WHERE c.id = $1 AND c.shop_id = $2`,
    [id, req.shopId],
  );
  if (!rows[0]) throw notFound('Customer');
  const { rows: entries } = await pool.query<EntryRow & { reversed_by: string | null }>(
    `SELECT e.*, r.id AS reversed_by FROM entries e LEFT JOIN entries r ON r.reverses_id = e.id
     WHERE e.customer_id = $1 ORDER BY e.occurred_at DESC, e.created_at DESC LIMIT 300`,
    [id],
  );
  res.json({ customer: customerJson(rows[0]), entries: entries.map((e) => ({ ...entryJson(e), reversedBy: e.reversed_by })) });
});

customersRouter.patch('/:id', async (req, res) => {
  const id = parse(z.string().uuid(), req.params.id);
  const b = parse(updateBody, req.body);
  const { rows } = await pool.query<CustomerRow>(
    `UPDATE customers SET
       name = COALESCE($3, name), name_key = COALESCE($4, name_key),
       note = CASE WHEN $5::boolean THEN $6 ELSE note END,
       phone = CASE WHEN $7::boolean THEN $8 ELSE phone END,
       updated_at = now()
     WHERE id = $1 AND shop_id = $2 RETURNING *`,
    [id, req.shopId, b.name ?? null, b.name ? nameKey(b.name) : null, b.note !== undefined, b.note ?? null, b.phone !== undefined, b.phone ?? null],
  );
  if (!rows[0]) throw notFound('Customer');
  res.json({ customer: customerJson(rows[0]) });
});

/** Gives the customer a new secret link (the old one stops working), e.g. if it was shared by mistake. */
customersRouter.post('/:id/rotate-link', async (req, res) => {
  const id = parse(z.string().uuid(), req.params.id);
  const { rows } = await pool.query<CustomerRow>(
    'UPDATE customers SET public_token = $3, updated_at = now() WHERE id = $1 AND shop_id = $2 RETURNING *',
    [id, req.shopId, randomBytes(18).toString('base64url')],
  );
  if (!rows[0]) throw notFound('Customer');
  res.json({ customer: customerJson(rows[0]) });
});
