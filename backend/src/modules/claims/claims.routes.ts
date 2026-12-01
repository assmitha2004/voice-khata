/**
 * "I've paid" from the customer's link.
 *
 * A UPI deep link can't tell us whether the payment went through, so the
 * customer taps "I've paid ₹X" and the shop confirms it (after seeing the money
 * in their UPI app). Only confirmation records a PAYMENT entry, through the same
 * ledger as everything else. The claim row is locked while it's resolved, so two
 * taps on "Confirm" can't record the payment twice.
 */
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../../db/pool.js';
import { conflict, notFound, parse } from '../../lib/http.js';
import { rupeesToPaise } from '../../lib/money.js';
import { publish } from '../../realtime.js';
import { requireShop } from '../auth/auth.js';
import { recordEntry } from '../entries/ledger.js';

interface ClaimRow { id: string; shop_id: string; customer_id: string; amount_paise: number; upi_ref: string | null; status: string; entry_id: string | null; created_at: Date; resolved_at: Date | null; customer_name?: string; customer_note?: string | null }
const claimJson = (c: ClaimRow) => ({ id: c.id, customerId: c.customer_id, customerName: c.customer_name, customerNote: c.customer_note ?? null, amountPaise: c.amount_paise, upiRef: c.upi_ref, status: c.status, entryId: c.entry_id, createdAt: c.created_at, resolvedAt: c.resolved_at });

/** Called from the public router: the customer says they paid. */
export async function createClaim(customerToken: string, amount: string | number, upiRef?: string | null) {
  const amountPaise = rupeesToPaise(amount);
  if (!amountPaise) throw conflict('Enter the amount you paid');
  const { rows } = await pool.query<{ id: string; shop_id: string; balance_paise: number }>('SELECT id, shop_id, balance_paise FROM customers WHERE public_token = $1', [customerToken]);
  const c = rows[0];
  if (!c) throw notFound('Link');
  try {
    const { rows: [claim] } = await pool.query<ClaimRow>(
      'INSERT INTO payment_claims (shop_id, customer_id, amount_paise, upi_ref) VALUES ($1, $2, $3, $4) RETURNING *',
      [c.shop_id, c.id, amountPaise, upiRef ?? null],
    );
    publish(c.shop_id, { type: 'claim', customerId: c.id });
    return claimJson(claim);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw conflict('You already told the shop about a payment. Please wait for them to confirm it.');
    throw e;
  }
}

export const claimsRouter = Router();
claimsRouter.use(requireShop);

claimsRouter.get('/', async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(['PENDING', 'CONFIRMED', 'REJECTED']).default('PENDING') }), req.query);
  const { rows } = await pool.query<ClaimRow>(
    `SELECT p.*, c.name AS customer_name, c.note AS customer_note FROM payment_claims p JOIN customers c ON c.id = p.customer_id
     WHERE p.shop_id = $1 AND p.status = $2 ORDER BY p.created_at DESC LIMIT 100`,
    [req.shopId, status],
  );
  res.json({ claims: rows.map(claimJson) });
});

async function lockPending(shopId: string, id: string) {
  return tx(async (c) => {
    const { rows } = await c.query<ClaimRow>('SELECT * FROM payment_claims WHERE id = $1 AND shop_id = $2 FOR UPDATE', [id, shopId]);
    if (!rows[0]) throw notFound('Payment claim');
    if (rows[0].status !== 'PENDING') throw conflict(`This payment was already ${rows[0].status.toLowerCase()}`);
    return rows[0];
  });
}

claimsRouter.post('/:id/confirm', async (req, res) => {
  const id = parse(z.string().uuid(), req.params.id);
  const claim = await lockPending(req.shopId!, id);
  // The claim id is the idempotency key: confirming twice can only ever record one payment.
  const r = await recordEntry({ shopId: req.shopId!, customerId: claim.customer_id, type: 'PAYMENT', amountPaise: claim.amount_paise, note: claim.upi_ref ? `UPI ref ${claim.upi_ref}` : 'Paid by UPI (confirmed)', idempotencyKey: `claim:${claim.id}` });
  await pool.query(`UPDATE payment_claims SET status = 'CONFIRMED', entry_id = $2, resolved_at = now() WHERE id = $1 AND status = 'PENDING'`, [id, r.entry.id]);
  publish(req.shopId!, { type: 'ledger', customerId: claim.customer_id });
  res.json({ ok: true, entryId: r.entry.id, balancePaise: r.balancePaise });
});

claimsRouter.post('/:id/reject', async (req, res) => {
  const id = parse(z.string().uuid(), req.params.id);
  const claim = await lockPending(req.shopId!, id);
  await pool.query(`UPDATE payment_claims SET status = 'REJECTED', resolved_at = now() WHERE id = $1 AND status = 'PENDING'`, [id]);
  publish(req.shopId!, { type: 'claim', customerId: claim.customer_id });
  res.json({ ok: true });
});
