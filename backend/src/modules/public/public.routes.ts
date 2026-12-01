/**
 * The customer's own read-only page: /c/:token (no login).
 * Only that customer's entries; no internal IDs, no other customers' data.
 */
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { notFound, parse } from '../../lib/http.js';
import { createClaim } from '../claims/claims.routes.js';
import { loadMedia } from '../media/media.js';

/** Standard UPI deep link; opens GPay/PhonePe/Paytm with payee and amount filled in. */
export function upiLink(upiId: string, payeeName: string, amountPaise: number, note: string): string {
  const params = new URLSearchParams({
    pa: upiId,
    pn: payeeName,
    am: (amountPaise / 100).toFixed(2),
    cu: 'INR',
    tn: note.slice(0, 50),
  });
  return `upi://pay?${params.toString()}`;
}

export const publicRouter = Router();

publicRouter.get('/c/:token', async (req, res) => {
  const token = parse(z.string().min(10).max(100), req.params.token);
  const { rows } = await pool.query<{ id: string; name: string; balance_paise: number; shop_name: string; upi_id: string | null; language: string }>(
    `SELECT c.id, c.name, c.balance_paise, s.name AS shop_name, s.upi_id, s.language
     FROM customers c JOIN shops s ON s.id = c.shop_id WHERE c.public_token = $1`,
    [token],
  );
  const c = rows[0];
  if (!c) throw notFound('Link');
  const { rows: entries } = await pool.query<{ type: string; amount_paise: number; delta_paise: number; items: string[]; occurred_at: Date; cancelled: boolean; voice_media_id: string | null; photo_media_id: string | null }>(
    `SELECT e.type, e.amount_paise, e.delta_paise, e.items, e.occurred_at, (r.id IS NOT NULL) AS cancelled, e.voice_media_id, e.photo_media_id
     FROM entries e LEFT JOIN entries r ON r.reverses_id = e.id
     WHERE e.customer_id = $1 ORDER BY e.occurred_at DESC, e.created_at DESC LIMIT 100`,
    [c.id],
  );
  const { rows: claims } = await pool.query<{ amount_paise: number; created_at: Date }>(
    `SELECT amount_paise, created_at FROM payment_claims WHERE customer_id = $1 AND status = 'PENDING'`, [c.id]);
  res.set('Cache-Control', 'no-store');
  res.json({
    customerName: c.name,
    shopName: c.shop_name,
    language: c.language,
    balancePaise: c.balance_paise,
    upiLink: c.upi_id && c.balance_paise > 0 ? upiLink(c.upi_id, c.shop_name, c.balance_paise, `Khata ${c.name}`) : null,
    pendingClaim: claims[0] ? { amountPaise: claims[0].amount_paise, createdAt: claims[0].created_at } : null,
    entries: entries.map((e) => ({
      type: e.type, amountPaise: e.amount_paise, deltaPaise: e.delta_paise, items: e.items, occurredAt: e.occurred_at, cancelled: e.cancelled,
      voiceId: e.voice_media_id, photoId: e.photo_media_id,
    })),
  });
});

/** The customer says they paid; the shop confirms it before it counts. */
publicRouter.post('/c/:token/claim', async (req, res) => {
  const token = parse(z.string().min(10).max(100), req.params.token);
  const b = parse(z.object({ amount: z.union([z.string(), z.number()]), upiRef: z.string().trim().max(40).nullish() }), req.body);
  res.status(201).json({ claim: await createClaim(token, b.amount, b.upiRef) });
});

/** A voice clip or bill photo attached to one of this customer's entries. */
publicRouter.get('/c/:token/media/:id', async (req, res) => {
  const token = parse(z.string().min(10).max(100), req.params.token);
  const id = parse(z.string().uuid(), req.params.id);
  const { rowCount } = await pool.query(
    `SELECT 1 FROM entries e JOIN customers c ON c.id = e.customer_id
     WHERE c.public_token = $1 AND (e.voice_media_id = $2 OR e.photo_media_id = $2)`,
    [token, id],
  );
  const m = rowCount ? await loadMedia(id) : null;
  if (!m) throw notFound('File');
  res.set({ 'Content-Type': m.mime, 'Cache-Control': 'private, max-age=3600' }).send(m.data);
});
