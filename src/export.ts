// A shop's own records, to keep or to open in Excel / Google Sheets / give to the accountant.
// CSV: UTF-8 with a BOM so Excel shows Tamil correctly; amounts in rupees with two decimals.
import type { DB } from './db.ts';

/** India time, as people read it: "2026-12-02 14:05". */
function local(iso: string): string {
  return new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 16).replace('T', ' ');
}
const rupees = (paise: number) => (paise / 100).toFixed(2);

/** One CSV cell. Text that Excel would run as a formula (=, +, -, @) is made plain text. */
function cell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return String(v);
  let s = v;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csv = (rows: Array<Array<string | number | null | undefined>>) => '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';

/** Every entry, oldest first, with the customer's details. Undone entries are marked, not hidden. */
export function entriesCsv(db: DB, shopId: number): string {
  const rows = db.prepare(`
    SELECT e.id, e.kind, e.amount_paise, e.note, e.created_at, e.source, e.transcript, e.reverses_entry_id,
      c.name, c.address, c.phone, a.note AS a_note,
      EXISTS (SELECT 1 FROM entries r WHERE r.reverses_entry_id = e.id) AS undone
    FROM entries e JOIN customers c ON c.id = e.customer_id LEFT JOIN entries a ON a.id = e.applies_to_entry_id
    WHERE e.shop_id = ? ORDER BY e.id`).all(shopId) as any[];
  const kind = (k: string) => (k === 'credit' ? 'Credit (கடன்)' : k === 'payment' ? 'Payment (வரவு)' : 'Undo (திருத்தம்)');
  return csv([
    ['Entry no', 'Date', 'Customer', 'Address', 'Phone', 'Type', 'Amount (Rs)', 'Note', 'Paid towards', 'Undone', 'Undoes entry', 'Said', 'How'],
    ...rows.map((r) => [r.id, local(r.created_at), r.name, r.address, r.phone, kind(r.kind), rupees(r.amount_paise), r.note, r.a_note,
      r.undone ? 'yes' : '', r.reverses_entry_id, r.transcript, r.source]),
  ]);
}

/** Every customer with what they owe now. */
export function customersCsv(db: DB, shopId: number): string {
  // Undone entries and their undo entries cancel out, so they are left out of both totals.
  const rows = db.prepare(`
    SELECT c.name, c.address, c.phone, c.created_at,
      COALESCE(SUM(CASE WHEN e.kind = 'credit' THEN e.amount_paise END), 0) AS taken,
      COALESCE(SUM(CASE WHEN e.kind = 'payment' THEN e.amount_paise END), 0) AS paid,
      MAX(e.created_at) AS last_at
    FROM customers c LEFT JOIN entries e ON e.customer_id = c.id AND e.kind IN ('credit', 'payment')
      AND NOT EXISTS (SELECT 1 FROM entries r WHERE r.reverses_entry_id = e.id)
    WHERE c.shop_id = ? GROUP BY c.id ORDER BY taken - paid DESC, c.name`).all(shopId) as any[];
  return csv([
    ['Customer', 'Address', 'Phone', 'Owes now (Rs)', 'Total taken (Rs)', 'Total paid (Rs)', 'Last entry', 'Customer since'],
    ...rows.map((r) => [r.name, r.address, r.phone, rupees(r.taken - r.paid), rupees(r.taken), rupees(r.paid), r.last_at ? local(r.last_at) : '', local(r.created_at)]),
  ]);
}

/** The shop's complete records as one file: a backup the shopkeeper can keep anywhere. */
export function shopExport(db: DB, shopId: number) {
  const shop = db.prepare('SELECT id, name, upi_vpa, created_at FROM shops WHERE id = ?').get(shopId);
  const customers = db.prepare('SELECT id, name, address, phone, share_token, created_at FROM customers WHERE shop_id = ? ORDER BY id').all(shopId);
  const entries = db.prepare(`SELECT id, customer_id, kind, amount_paise, note, reverses_entry_id, applies_to_entry_id, source, transcript,
    idempotency_key, created_at FROM entries WHERE shop_id = ? ORDER BY id`).all(shopId);
  return { format: 'voice-khata-backup', version: 1, exportedAt: new Date().toISOString(), shop, customers, entries };
}
