/**
 * Answers to spoken questions. Each question type maps to ONE fixed, parameterised
 * query; the facts always come from the database, never from the AI.
 * Every answer comes in English and Tamil (the app speaks it in the shop's language).
 */
import { pool } from '../../db/pool.js';
import { formatRupees } from '../../lib/money.js';
import type { Question } from './intent.js';

export interface Answer {
  question: Question;
  en: string;
  ta: string;
  /** yes / no for has_paid; null otherwise */
  yes?: boolean | null;
  customers?: { id: string; name: string; note: string | null; balancePaise: number; days?: number | null }[];
  customerId?: string;
}

const ta = (paise: number) => `${formatRupees(paise).replace('₹', '')} ரூபாய்`;
const dateEn = (d: Date) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
const dateTa = (d: Date) => d.toLocaleDateString('ta-IN', { day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' });
const listEn = (xs: { name: string; balancePaise: number }[]) => xs.map((c) => `${c.name} ${formatRupees(c.balancePaise)}`).join(', ');
const listTa = (xs: { name: string; balancePaise: number }[]) => xs.map((c) => `${c.name} ${ta(c.balancePaise)}`).join(', ');

interface Cust { id: string; name: string; note: string | null; balance_paise: number }

async function lastPayment(customerId: string) {
  const { rows } = await pool.query<{ amount_paise: number; occurred_at: Date }>(
    `SELECT e.amount_paise, e.occurred_at FROM entries e
     WHERE e.customer_id = $1 AND e.type = 'PAYMENT' AND NOT EXISTS (SELECT 1 FROM entries r WHERE r.reverses_id = e.id)
     ORDER BY e.occurred_at DESC LIMIT 1`,
    [customerId],
  );
  return rows[0] ?? null;
}

export async function answerAboutCustomer(question: Question, c: Cust): Promise<Answer> {
  const owes = c.balance_paise > 0;
  if (question === 'last_payment') {
    const p = await lastPayment(c.id);
    return p
      ? { question, customerId: c.id, en: `${c.name} last paid ${formatRupees(p.amount_paise)} on ${dateEn(p.occurred_at)}.${owes ? ` Still owes ${formatRupees(c.balance_paise)}.` : ''}`,
          ta: `${c.name} கடைசியாக ${dateTa(p.occurred_at)} அன்று ${ta(p.amount_paise)} கொடுத்தார்.${owes ? ` இன்னும் ${ta(c.balance_paise)} பாக்கி.` : ''}` }
      : { question, customerId: c.id, en: `${c.name} has not made any payment yet.${owes ? ` Owes ${formatRupees(c.balance_paise)}.` : ''}`,
          ta: `${c.name} இன்னும் எந்தப் பணமும் கொடுக்கவில்லை.${owes ? ` ${ta(c.balance_paise)} பாக்கி.` : ''}` };
  }
  if (question === 'has_paid') {
    if (!owes) {
      const p = await lastPayment(c.id);
      return { question, customerId: c.id, yes: true,
        en: `Yes. ${c.name} has no balance due.${p ? ` Last payment: ${formatRupees(p.amount_paise)} on ${dateEn(p.occurred_at)}.` : ''}`,
        ta: `ஆமாம். ${c.name} எந்தப் பாக்கியும் இல்லை.${p ? ` கடைசியாக ${dateTa(p.occurred_at)} அன்று ${ta(p.amount_paise)} கொடுத்தார்.` : ''}` };
    }
    return { question, customerId: c.id, yes: false,
      en: `No. ${c.name} still owes ${formatRupees(c.balance_paise)}.`,
      ta: `இல்லை. ${c.name} இன்னும் ${ta(c.balance_paise)} தர வேண்டும்.` };
  }
  // balance (default for any customer question)
  return owes
    ? { question: 'balance', customerId: c.id, en: `${c.name} owes ${formatRupees(c.balance_paise)}.`, ta: `${c.name} ${ta(c.balance_paise)} தர வேண்டும்.` }
    : c.balance_paise < 0
      ? { question: 'balance', customerId: c.id, en: `${c.name} has paid ${formatRupees(-c.balance_paise)} in advance.`, ta: `${c.name} ${ta(-c.balance_paise)} முன்பணம் கொடுத்துள்ளார்.` }
      : { question: 'balance', customerId: c.id, en: `${c.name} has no balance due.`, ta: `${c.name} எந்தப் பாக்கியும் இல்லை.` };
}

export async function answerShopQuestion(shopId: string, question: Question, days?: number | null): Promise<Answer> {
  if (question === 'today_summary') {
    const { rows: [d] } = await pool.query<{ given: number; collected: number }>(
      `SELECT COALESCE(SUM(CASE WHEN e.type = 'CREDIT' THEN e.amount_paise WHEN e.type = 'REVERSAL' AND o.type = 'CREDIT' THEN -e.amount_paise ELSE 0 END), 0)::bigint AS given,
              COALESCE(SUM(CASE WHEN e.type = 'PAYMENT' THEN e.amount_paise WHEN e.type = 'REVERSAL' AND o.type = 'PAYMENT' THEN -e.amount_paise ELSE 0 END), 0)::bigint AS collected
       FROM entries e LEFT JOIN entries o ON o.id = e.reverses_id
       WHERE e.shop_id = $1 AND (e.occurred_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date`,
      [shopId],
    );
    return { question, en: `Today you collected ${formatRupees(d.collected)} and gave ${formatRupees(d.given)} on credit.`,
      ta: `இன்று ${ta(d.collected)} வசூல் ஆனது, ${ta(d.given)} கடன் கொடுத்தீர்கள்.` };
  }
  const minDays = question === 'pending_over_days' ? (days ?? 7) : 0;
  const { rows } = await pool.query<Cust & { days: number | null }>(
    `SELECT c.id, c.name, c.note, c.balance_paise,
            (SELECT floor(extract(epoch FROM now() - MIN(x.occurred_at)) / 86400)::int FROM (
               SELECT e.occurred_at, e.delta_paise,
                      SUM(GREATEST(e.delta_paise, 0)) OVER (ORDER BY e.occurred_at, e.created_at) AS credited,
                      SUM(GREATEST(-e.delta_paise, 0)) OVER () AS paid
               FROM entries e WHERE e.customer_id = c.id) x
             WHERE x.delta_paise > 0 AND x.credited > x.paid) AS days
     FROM customers c WHERE c.shop_id = $1 AND c.balance_paise > 0
     ORDER BY c.balance_paise DESC`,
    [shopId],
  );
  const list = rows.filter((r) => (r.days ?? 0) >= minDays).map((r) => ({ id: r.id, name: r.name, note: r.note, balancePaise: r.balance_paise, days: r.days }));
  const total = list.reduce((s, c) => s + c.balancePaise, 0);
  const top = list.slice(0, 5);
  const more = list.length > 5 ? list.length - 5 : 0;
  if (!list.length) {
    return question === 'pending_over_days'
      ? { question, customers: [], en: `Nobody has dues older than ${minDays} days.`, ta: `${minDays} நாளுக்கு மேல் யாருக்கும் பாக்கி இல்லை.` }
      : { question, customers: [], en: 'Nobody owes you anything right now.', ta: 'இப்போது யாருக்கும் பாக்கி இல்லை.' };
  }
  const head = question === 'pending_over_days'
    ? { en: `${list.length} customer${list.length === 1 ? '' : 's'} with dues older than ${minDays} days, ${formatRupees(total)} in all`,
        ta: `${minDays} நாளுக்கு மேல் ${list.length} பேருக்கு மொத்தம் ${ta(total)} பாக்கி` }
    : { en: `${list.length} customer${list.length === 1 ? ' owes' : 's owe'} you ${formatRupees(total)}`, ta: `${list.length} பேர் மொத்தம் ${ta(total)} தர வேண்டும்` };
  return {
    question,
    customers: list,
    en: `${head.en}: ${listEn(top)}${more ? `, and ${more} more` : ''}.`,
    ta: `${head.ta}: ${listTa(top)}${more ? `, மேலும் ${more} பேர்` : ''}.`,
  };
}
