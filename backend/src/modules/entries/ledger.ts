/**
 * The ledger: the only code that changes money.
 *
 * Every write follows the same steps inside ONE transaction:
 *   1. If this idempotency key was already used, return that entry (no new write).
 *   2. Lock the customer row (SELECT ... FOR UPDATE) so concurrent writes for the
 *      same customer happen one after another, never interleaved.
 *   3. Insert the append-only entry.
 *   4. Update the cached balance by the entry's delta.
 * If two requests with the same key race, the UNIQUE (shop_id, idempotency_key)
 * constraint makes the second insert fail; we then return the first one.
 */
import type pg from 'pg';
import { pool, tx } from '../../db/pool.js';
import { badRequest, conflict, notFound } from '../../lib/http.js';
import { deltaFor, MAX_ENTRY_PAISE } from '../../lib/money.js';

export interface EntryRow {
  id: string;
  shop_id: string;
  customer_id: string;
  type: 'CREDIT' | 'PAYMENT' | 'REVERSAL';
  amount_paise: number;
  delta_paise: number;
  items: string[];
  note: string | null;
  source: 'TYPED' | 'VOICE' | 'PHOTO';
  transcript: string | null;
  voice_media_id: string | null;
  photo_media_id: string | null;
  reverses_id: string | null;
  idempotency_key: string;
  occurred_at: Date;
  created_at: Date;
}

export interface WriteResult { entry: EntryRow; balancePaise: number; replayed: boolean }

export interface NewEntry {
  shopId: string;
  customerId: string;
  type: 'CREDIT' | 'PAYMENT';
  amountPaise: number;
  items?: string[];
  note?: string | null;
  source?: 'TYPED' | 'VOICE' | 'PHOTO';
  transcript?: string | null;
  voiceMediaId?: string | null;
  photoMediaId?: string | null;
  idempotencyKey: string;
  occurredAt?: Date;
}

async function findByKey(db: pg.Pool | pg.PoolClient, shopId: string, key: string): Promise<WriteResult | null> {
  const { rows } = await db.query<EntryRow & { balance_paise: number }>(
    `SELECT e.*, c.balance_paise FROM entries e JOIN customers c ON c.id = e.customer_id
     WHERE e.shop_id = $1 AND e.idempotency_key = $2`,
    [shopId, key],
  );
  if (!rows[0]) return null;
  const { balance_paise, ...entry } = rows[0];
  return { entry, balancePaise: balance_paise, replayed: true };
}

const isUniqueViolation = (e: unknown, constraint?: string) =>
  (e as { code?: string }).code === '23505' && (!constraint || (e as { constraint?: string }).constraint === constraint);

/** Locks the customer row for the rest of the transaction. */
async function lockCustomer(c: pg.PoolClient, shopId: string, customerId: string): Promise<number> {
  const { rows } = await c.query<{ balance_paise: number }>(
    'SELECT balance_paise FROM customers WHERE id = $1 AND shop_id = $2 FOR UPDATE',
    [customerId, shopId],
  );
  if (!rows[0]) throw notFound('Customer');
  return rows[0].balance_paise;
}

async function applyDelta(c: pg.PoolClient, customerId: string, delta: number): Promise<number> {
  const { rows } = await c.query<{ balance_paise: number }>(
    'UPDATE customers SET balance_paise = balance_paise + $2, updated_at = now() WHERE id = $1 RETURNING balance_paise',
    [customerId, delta],
  );
  return rows[0].balance_paise;
}

async function withIdempotency(shopId: string, key: string, write: (c: pg.PoolClient) => Promise<WriteResult>): Promise<WriteResult> {
  const earlier = await findByKey(pool, shopId, key);
  if (earlier) return earlier;
  try {
    return await tx(write);
  } catch (e) {
    // Lost a race with a request using the same key: return the winner's entry.
    if (isUniqueViolation(e, 'entries_shop_id_idempotency_key_key')) {
      const winner = await findByKey(pool, shopId, key);
      if (winner) return winner;
    }
    throw e;
  }
}

export async function recordEntry(n: NewEntry): Promise<WriteResult> {
  if (!Number.isInteger(n.amountPaise) || n.amountPaise <= 0) throw badRequest('Amount must be more than zero');
  if (n.amountPaise > MAX_ENTRY_PAISE) throw badRequest('Amount is too large for one entry');
  const delta = deltaFor(n.type, n.amountPaise);
  return withIdempotency(n.shopId, n.idempotencyKey, async (c) => {
    await lockCustomer(c, n.shopId, n.customerId);
    const { rows } = await c.query<EntryRow>(
      `INSERT INTO entries (shop_id, customer_id, type, amount_paise, delta_paise, items, note, source, transcript, voice_media_id, photo_media_id, idempotency_key, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, COALESCE($13, now())) RETURNING *`,
      [n.shopId, n.customerId, n.type, n.amountPaise, delta, n.items ?? [], n.note ?? null, n.source ?? 'TYPED', n.transcript ?? null, n.voiceMediaId ?? null, n.photoMediaId ?? null, n.idempotencyKey, n.occurredAt ?? null],
    );
    const balancePaise = await applyDelta(c, n.customerId, delta);
    return { entry: rows[0], balancePaise, replayed: false };
  });
}

/** Cancels an entry by adding an opposite REVERSAL entry. An entry can be reversed once; a reversal can't be reversed. */
export async function reverseEntry(shopId: string, entryId: string, idempotencyKey: string, reason?: string | null): Promise<WriteResult> {
  return withIdempotency(shopId, idempotencyKey, async (c) => {
    const { rows: found } = await c.query<EntryRow>('SELECT * FROM entries WHERE id = $1 AND shop_id = $2', [entryId, shopId]);
    const original = found[0];
    if (!original) throw notFound('Entry');
    if (original.type === 'REVERSAL') throw badRequest('A correction cannot itself be cancelled. Add a new entry instead.');
    await lockCustomer(c, shopId, original.customer_id);
    try {
      const { rows } = await c.query<EntryRow>(
        `INSERT INTO entries (shop_id, customer_id, type, amount_paise, delta_paise, items, note, source, reverses_id, idempotency_key)
         VALUES ($1, $2, 'REVERSAL', $3, $4, $5, $6, 'TYPED', $7, $8) RETURNING *`,
        [shopId, original.customer_id, original.amount_paise, -original.delta_paise, original.items, reason ?? null, original.id, idempotencyKey],
      );
      const balancePaise = await applyDelta(c, original.customer_id, -original.delta_paise);
      return { entry: rows[0], balancePaise, replayed: false };
    } catch (e) {
      if (isUniqueViolation(e, 'entries_reverses_id_key')) throw conflict('This entry was already cancelled');
      throw e;
    }
  });
}

/** Balance recomputed from history; used by tests and the integrity check. */
export async function balanceFromHistory(customerId: string): Promise<number> {
  const { rows } = await pool.query<{ sum: number }>('SELECT COALESCE(SUM(delta_paise), 0)::bigint AS sum FROM entries WHERE customer_id = $1', [customerId]);
  return rows[0].sum;
}
