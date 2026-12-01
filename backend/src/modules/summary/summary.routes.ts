import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { parse } from '../../lib/http.js';
import { requireShop } from '../auth/auth.js';

export const summaryRouter = Router();
summaryRouter.use(requireShop);

/**
 * GET /summary?date=YYYY-MM-DD — the shop's day at a glance, in India time.
 * - givenOnCredit / collected: that day's credits and payments (reversals net them out)
 * - outstanding: total all customers owe right now
 * - topOwing: biggest balances
 */
summaryRouter.get('/', async (req, res) => {
  const { date } = parse(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), req.query);
  const tz = 'Asia/Kolkata';
  const { rows: [day] } = await pool.query<{ given: number; collected: number; entries: number; date: string }>(
    `WITH d AS (SELECT COALESCE($2::date, (now() AT TIME ZONE '${tz}')::date) AS day)
     SELECT d.day::text AS date,
            COALESCE(SUM(CASE WHEN e.type = 'CREDIT' THEN e.amount_paise
                              WHEN e.type = 'REVERSAL' AND o.type = 'CREDIT' THEN -e.amount_paise ELSE 0 END), 0)::bigint AS given,
            COALESCE(SUM(CASE WHEN e.type = 'PAYMENT' THEN e.amount_paise
                              WHEN e.type = 'REVERSAL' AND o.type = 'PAYMENT' THEN -e.amount_paise ELSE 0 END), 0)::bigint AS collected,
            COUNT(e.id)::int AS entries
     FROM d LEFT JOIN entries e
       ON e.shop_id = $1 AND (e.occurred_at AT TIME ZONE '${tz}')::date = d.day
     LEFT JOIN entries o ON o.id = e.reverses_id
     GROUP BY d.day`,
    [req.shopId, date ?? null],
  );
  const { rows: [totals] } = await pool.query<{ outstanding: number; owing: number; customers: number }>(
    `SELECT COALESCE(SUM(balance_paise) FILTER (WHERE balance_paise > 0), 0)::bigint AS outstanding,
            COUNT(*) FILTER (WHERE balance_paise > 0)::int AS owing,
            COUNT(*)::int AS customers
     FROM customers WHERE shop_id = $1`,
    [req.shopId],
  );
  const { rows: top } = await pool.query<{ id: string; name: string; note: string | null; balance_paise: number }>(
    `SELECT id, name, note, balance_paise FROM customers WHERE shop_id = $1 AND balance_paise > 0
     ORDER BY balance_paise DESC LIMIT 5`,
    [req.shopId],
  );
  res.json({
    date: day.date,
    givenOnCreditPaise: day.given,
    collectedPaise: day.collected,
    entryCount: day.entries,
    outstandingPaise: totals.outstanding,
    customersOwing: totals.owing,
    customerCount: totals.customers,
    topOwing: top.map((c) => ({ id: c.id, name: c.name, note: c.note, balancePaise: c.balance_paise })),
  });
});
