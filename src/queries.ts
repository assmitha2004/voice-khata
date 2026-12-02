// Ledger lookups for the question menu (src/parse/asks.ts). Plain SQL over the append-only ledger:
// undone entries and the entries that undo them are left out everywhere, like the bill.
import type { DB } from './db.ts';
import type { Period } from './parse/asks.ts';
import { sameItem } from './parse/items.ts';

const LIVE = `e.kind IN ('credit', 'payment') AND NOT EXISTS (SELECT 1 FROM entries r WHERE r.reverses_entry_id = e.id)`;

export interface LedgerLine { id: number; kind: 'credit' | 'payment'; amount_paise: number; note: string | null; created_at: string; applies_to_note: string | null }

/** Shop time is India time: "today" starts at midnight IST. Returns [from, to) as ISO strings (UTC). */
export function periodRange(period: Period, now = new Date()): { from: string; to: string } {
  const IST = 330 * 60_000;
  const local = new Date(now.getTime() + IST); // fields read with getUTC* are IST wall-clock
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - IST;
  const day = 86_400_000;
  let from = midnight, to = now.getTime() + 1;
  if (period === 'yesterday') { from = midnight - day; to = midnight; }
  else if (period === 'week') from = midnight - ((local.getUTCDay() + 6) % 7) * day; // since Monday
  else if (period === 'month') from = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - IST;
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

const lineOf = (r: any): LedgerLine => ({ id: r.id, kind: r.kind, amount_paise: r.amount_paise, note: r.note, created_at: r.created_at, applies_to_note: r.a_note ?? null });

/** Their most recent payment. */
export function lastPayment(db: DB, shopId: number, customerId: number): LedgerLine | null {
  const r = db.prepare(`SELECT e.*, a.note AS a_note FROM entries e LEFT JOIN entries a ON a.id = e.applies_to_entry_id
    WHERE e.shop_id = ? AND e.customer_id = ? AND e.kind = 'payment' AND ${LIVE} ORDER BY e.id DESC LIMIT 1`).get(shopId, customerId);
  return r ? lineOf(r) : null;
}

/** Their most recent purchase on credit — of that item if one is named ("paal" also finds "milk"). */
export function lastPurchase(db: DB, shopId: number, customerId: number, item?: string | null): LedgerLine | null {
  const rows = db.prepare(`SELECT e.* FROM entries e WHERE e.shop_id = ? AND e.customer_id = ? AND e.kind = 'credit' AND ${LIVE}
    ORDER BY e.id DESC LIMIT 500`).all(shopId, customerId) as any[];
  const r = item?.trim() ? rows.find((x) => sameItem(x.note, item)) : rows[0];
  return r ? lineOf(r) : null;
}

export interface PeriodTotals { from: string; to: string; taken_paise: number; paid_paise: number; credits: number; payments: number; lines: LedgerLine[] }

/** Taken and paid in a period, for one customer or (customerId null) the whole shop. */
export function periodTotals(db: DB, shopId: number, customerId: number | null, period: Period, now = new Date()): PeriodTotals {
  const { from, to } = periodRange(period, now);
  const rows = db.prepare(`SELECT e.*, a.note AS a_note, c.name AS customer_name FROM entries e
      LEFT JOIN entries a ON a.id = e.applies_to_entry_id JOIN customers c ON c.id = e.customer_id
    WHERE e.shop_id = ? AND (? IS NULL OR e.customer_id = ?) AND e.created_at >= ? AND e.created_at < ? AND ${LIVE}
    ORDER BY e.id`).all(shopId, customerId, customerId, from, to) as any[];
  const lines = rows.map((r) => ({ ...lineOf(r), customer_name: r.customer_name as string, customer_id: r.customer_id as number }));
  const sum = (k: 'credit' | 'payment') => lines.filter((l) => l.kind === k).reduce((a, l) => a + l.amount_paise, 0);
  return {
    from, to, taken_paise: sum('credit'), paid_paise: sum('payment'),
    credits: lines.filter((l) => l.kind === 'credit').length, payments: lines.filter((l) => l.kind === 'payment').length, lines,
  };
}

export interface Debtor { id: number; name: string; address: string | null; balance_paise: number }

/** Who owes the most (balance above zero), largest first. */
export function topDebtors(db: DB, shopId: number, limit = 5): { top: Debtor[]; count: number; total_paise: number } {
  // Same balance as everywhere else: the entry_deltas view (reversals included).
  const rows = db.prepare(`
    SELECT c.id, c.name, c.address, COALESCE(SUM(d.delta_paise), 0) AS balance_paise
    FROM customers c LEFT JOIN entry_deltas d ON d.customer_id = c.id
    WHERE c.shop_id = ? GROUP BY c.id HAVING balance_paise > 0 ORDER BY balance_paise DESC, c.id`).all(shopId) as any[];
  return { top: rows.slice(0, limit).map((r) => ({ id: r.id, name: r.name, address: r.address, balance_paise: r.balance_paise })), count: rows.length, total_paise: rows.reduce((a, r) => a + r.balance_paise, 0) };
}
