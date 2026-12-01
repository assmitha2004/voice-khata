/**
 * The customer's own read-only page: /c/:token (no login).
 * Only that customer's entries; no internal IDs, no other customers' data.
 */
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { notFound, parse } from '../../lib/http.js';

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
  const { rows: entries } = await pool.query<{ type: string; amount_paise: number; delta_paise: number; items: string[]; occurred_at: Date; cancelled: boolean }>(
    `SELECT e.type, e.amount_paise, e.delta_paise, e.items, e.occurred_at, (r.id IS NOT NULL) AS cancelled
     FROM entries e LEFT JOIN entries r ON r.reverses_id = e.id
     WHERE e.customer_id = $1 ORDER BY e.occurred_at DESC, e.created_at DESC LIMIT 100`,
    [c.id],
  );
  res.set('Cache-Control', 'no-store');
  res.json({
    customerName: c.name,
    shopName: c.shop_name,
    language: c.language,
    balancePaise: c.balance_paise,
    upiLink: c.upi_id && c.balance_paise > 0 ? upiLink(c.upi_id, c.shop_name, c.balance_paise, `Khata ${c.name}`) : null,
    entries: entries.map((e) => ({ type: e.type, amountPaise: e.amount_paise, deltaPaise: e.delta_paise, items: e.items, occurredAt: e.occurred_at, cancelled: e.cancelled })),
  });
});
