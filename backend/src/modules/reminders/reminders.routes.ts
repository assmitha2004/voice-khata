/**
 * Payment reminders.
 *
 * Who is due: balance > 0, the oldest unpaid credit is at least
 * `reminder_after_days` old (first-in-first-out), and they weren't reminded in
 * the last 3 days. The app prepares a polite WhatsApp message for each; the
 * shopkeeper taps to send it from their own WhatsApp (free, and customers
 * recognise the shop's number). Sending is then logged so nobody is nagged daily.
 * Fully automatic sending would need a paid WhatsApp Business API account.
 */
import { Router } from 'express';
import { z } from 'zod';
import { appBaseFor } from '../../config.js';
import { pool } from '../../db/pool.js';
import { notFound, parse } from '../../lib/http.js';
import { formatRupees } from '../../lib/money.js';
import { requireShop } from '../auth/auth.js';

export const REMIND_GAP_DAYS = 3;

export function reminderText(lang: string, shop: string, customer: string, balancePaise: number, link: string): string {
  const amt = formatRupees(balancePaise);
  return lang === 'en'
    ? `Hello ${customer}, a gentle reminder from ${shop}: your balance is ${amt}. You can see the details and pay by UPI here: ${link} Thank you!`
    : `வணக்கம் ${customer}, ${shop} கடையிலிருந்து ஒரு நினைவூட்டல்: உங்கள் பாக்கி ${amt}. விவரங்களைப் பார்க்கவும் UPI மூலம் செலுத்தவும்: ${link} நன்றி!`;
}

export const remindersRouter = Router();
remindersRouter.use(requireShop);

remindersRouter.get('/', async (req, res) => {
  const { rows: [shop] } = await pool.query<{ name: string; language: string; reminder_after_days: number }>('SELECT name, language, reminder_after_days FROM shops WHERE id = $1', [req.shopId]);
  const { rows } = await pool.query<{ id: string; name: string; note: string | null; phone: string | null; balance_paise: number; public_token: string; last_reminded_at: Date | null; days: number }>(
    `SELECT * FROM (
       SELECT c.id, c.name, c.note, c.phone, c.balance_paise, c.public_token, c.last_reminded_at,
              (SELECT floor(extract(epoch FROM now() - MIN(x.occurred_at)) / 86400)::int FROM (
                 SELECT e.occurred_at, e.delta_paise,
                        SUM(GREATEST(e.delta_paise, 0)) OVER (ORDER BY e.occurred_at, e.created_at) AS credited,
                        SUM(GREATEST(-e.delta_paise, 0)) OVER () AS paid
                 FROM entries e WHERE e.customer_id = c.id) x
               WHERE x.delta_paise > 0 AND x.credited > x.paid) AS days
       FROM customers c
       WHERE c.shop_id = $1 AND c.balance_paise > 0
         AND (c.last_reminded_at IS NULL OR c.last_reminded_at < now() - make_interval(days => $2))
     ) d WHERE d.days >= $3
     ORDER BY d.days DESC, d.balance_paise DESC`,
    [req.shopId, REMIND_GAP_DAYS, shop.reminder_after_days],
  );
  res.json({
    afterDays: shop.reminder_after_days,
    due: rows.map((c) => {
      const link = `${appBaseFor(req.headers.origin)}/c/${c.public_token}`;
      const text = reminderText(shop.language, shop.name, c.name, c.balance_paise, link);
      return {
        customerId: c.id, name: c.name, note: c.note, phone: c.phone, balancePaise: c.balance_paise, days: c.days,
        lastRemindedAt: c.last_reminded_at, message: text,
        whatsappUrl: `https://wa.me/${c.phone ? c.phone.replace(/\D/g, '') : ''}?text=${encodeURIComponent(text)}`,
      };
    }),
  });
});

remindersRouter.post('/:customerId/sent', async (req, res) => {
  const id = parse(z.string().uuid(), req.params.customerId);
  const { rowCount } = await pool.query('UPDATE customers SET last_reminded_at = now() WHERE id = $1 AND shop_id = $2', [id, req.shopId]);
  if (!rowCount) throw notFound('Customer');
  res.json({ ok: true });
});

remindersRouter.put('/settings', async (req, res) => {
  const { afterDays } = parse(z.object({ afterDays: z.number().int().min(1).max(90) }), req.body);
  await pool.query('UPDATE shops SET reminder_after_days = $2 WHERE id = $1', [req.shopId, afterDays]);
  res.json({ afterDays });
});
