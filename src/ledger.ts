import { randomBytes } from 'node:crypto';
import { transaction, type DB } from './db.ts';
import { assertEntryPaise } from './money.ts';
import { nameKey, nameSoundKey, addressKey, compareAddresses } from './parse/phonetic.ts';

export { nameKey } from './parse/phonetic.ts';

export type EntryKind = 'credit' | 'payment' | 'reversal';
export type EntrySource = 'voice' | 'manual';

export interface Shop { id: number; name: string; upi_vpa: string | null; created_at: string }
export interface Customer {
  id: number; shop_id: number; name: string; address: string | null; phone: string | null; share_token: string; created_at: string;
}
export interface Entry {
  id: number; shop_id: number; customer_id: number; kind: EntryKind; amount_paise: number;
  note: string | null; reverses_entry_id: number | null; source: EntrySource;
  transcript: string | null; idempotency_key: string; created_at: string;
  /** For a payment: the credit it was paid towards ("half of the rice"). */
  applies_to_entry_id: number | null;
}

export type LedgerErrorCode =
  | 'NOT_FOUND' | 'DUPLICATE_CUSTOMER' | 'ADDRESS_NEEDED' | 'IDEMPOTENCY_CONFLICT'
  | 'ALREADY_REVERSED' | 'INVALID_INPUT';

export class LedgerError extends Error {
  readonly code: LedgerErrorCode;
  /** DUPLICATE_CUSTOMER / ADDRESS_NEEDED: the customer(s) already there. */
  readonly customerIds: number[];
  constructor(code: LedgerErrorCode, message: string, customerIds: number[] = []) {
    super(message); this.code = code; this.customerIds = customerIds;
  }
}

const UPI_VPA = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/;

/** Unguessable token for the customer's private link. 128 bits, URL-safe. */
function newShareToken(): string {
  return randomBytes(16).toString('base64url');
}

// ---------- shops & customers ----------

export function createShop(db: DB, input: { name: string; upiVpa?: string | null }): Shop {
  const name = input.name.trim();
  if (!name) throw new LedgerError('INVALID_INPUT', 'shop name is required');
  const upi = input.upiVpa?.trim() || null;
  if (upi && !UPI_VPA.test(upi)) throw new LedgerError('INVALID_INPUT', `invalid UPI ID: ${upi}`);
  return db.prepare('INSERT INTO shops (name, upi_vpa) VALUES (?, ?) RETURNING *').get(name, upi) as unknown as Shop;
}

export function getShop(db: DB, shopId: number): Shop | undefined {
  return db.prepare('SELECT * FROM shops WHERE id = ?').get(shopId) as Shop | undefined;
}

const clean = (v: string | null | undefined) => v?.normalize('NFC').trim().replace(/\s+/g, ' ') || null;

/**
 * Who in this shop is already "the same person" as name + address?
 * Same-sounding name (either script) and, when addresses are given, the same place.
 * Two customers may share a name only if their addresses tell them apart.
 */
function sameNameClash(db: DB, shopId: number, name: string, address: string | null, exceptId?: number): LedgerError | null {
  const key = nameSoundKey(name);
  const others = (db.prepare('SELECT * FROM customers WHERE shop_id = ?').all(shopId) as unknown as Customer[])
    .filter((c) => c.id !== exceptId && nameSoundKey(c.name) === key);
  if (!others.length) return null;
  if (address) {
    const same = others.filter((c) => c.address && compareAddresses(address, c.address) === 'same');
    if (same.length) return new LedgerError('DUPLICATE_CUSTOMER', `"${name}" at "${address}" already exists`, same.map((c) => c.id));
    const noAddr = others.filter((c) => !c.address);
    // An existing same-name customer with no address could be this very person: the shopkeeper must say.
    if (noAddr.length) return new LedgerError('ADDRESS_NEEDED', `"${noAddr[0]!.name}" has no address yet; add theirs first, or pick them`, noAddr.map((c) => c.id));
    return null;
  }
  const noAddr = others.filter((c) => !c.address);
  if (noAddr.length) return new LedgerError('DUPLICATE_CUSTOMER', `customer "${name}" already exists in this shop`, noAddr.map((c) => c.id));
  return new LedgerError('ADDRESS_NEEDED', `there is already a "${others[0]!.name}"; give an address to tell them apart`, others.map((c) => c.id));
}

export function addCustomer(db: DB, shopId: number, input: { name: string; phone?: string | null; address?: string | null }): Customer {
  const name = clean(input.name);
  if (!name) throw new LedgerError('INVALID_INPUT', 'customer name is required');
  if (!getShop(db, shopId)) throw new LedgerError('NOT_FOUND', `shop ${shopId} not found`);
  const phone = input.phone?.replace(/[\s-]/g, '') || null;
  if (phone && !/^\+?\d{10,13}$/.test(phone)) throw new LedgerError('INVALID_INPUT', `invalid phone: ${phone}`);
  const address = clean(input.address);
  return transaction(db, () => {
    const clash = sameNameClash(db, shopId, name, address);
    if (clash) throw clash;
    try {
      return db
        .prepare('INSERT INTO customers (shop_id, name, name_key, address, address_key, phone, share_token) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *')
        .get(shopId, name, nameKey(name), address, addressKey(address), phone, newShareToken()) as unknown as Customer;
    } catch (err) {
      if (isUniqueViolation(err, 'customers.shop_id')) throw new LedgerError('DUPLICATE_CUSTOMER', `customer "${name}" already exists in this shop`);
      throw err;
    }
  });
}

/** Add or change a customer's address / phone (names stay as first saved). */
export function updateCustomer(db: DB, shopId: number, customerId: number, input: { phone?: string | null; address?: string | null }): Customer {
  return transaction(db, () => {
    const c = getCustomer(db, shopId, customerId);
    if (!c) throw new LedgerError('NOT_FOUND', `customer ${customerId} not found`);
    const address = input.address === undefined ? c.address : clean(input.address);
    const phone = input.phone === undefined ? c.phone : (input.phone?.replace(/[\s-]/g, '') || null);
    if (phone && !/^\+?\d{10,13}$/.test(phone)) throw new LedgerError('INVALID_INPUT', `invalid phone: ${phone}`);
    if (address !== c.address) {
      const clash = sameNameClash(db, shopId, c.name, address, c.id);
      if (clash && clash.code === 'DUPLICATE_CUSTOMER') throw clash;
    }
    try {
      return db.prepare('UPDATE customers SET address = ?, address_key = ?, phone = ? WHERE id = ? RETURNING *')
        .get(address, addressKey(address), phone, c.id) as unknown as Customer;
    } catch (err) {
      if (isUniqueViolation(err, 'customers.shop_id')) throw new LedgerError('DUPLICATE_CUSTOMER', `another "${c.name}" already has this address`);
      throw err;
    }
  });
}

export function getCustomer(db: DB, shopId: number, customerId: number): Customer | undefined {
  return db.prepare('SELECT * FROM customers WHERE id = ? AND shop_id = ?').get(customerId, shopId) as Customer | undefined;
}

export function findCustomerByName(db: DB, shopId: number, name: string): Customer | undefined {
  return db.prepare('SELECT * FROM customers WHERE shop_id = ? AND name_key = ?').get(shopId, nameKey(name)) as Customer | undefined;
}

export function listCustomers(db: DB, shopId: number): Array<Customer & { balance_paise: number; last_entry_at: string | null }> {
  return db.prepare(`
    SELECT c.*, COALESCE(SUM(d.delta_paise), 0) AS balance_paise, MAX(d.created_at) AS last_entry_at
    FROM customers c LEFT JOIN entry_deltas d ON d.customer_id = c.id
    WHERE c.shop_id = ?
    GROUP BY c.id
    ORDER BY balance_paise DESC, c.name
  `).all(shopId) as any;
}

// ---------- entries ----------

export interface RecordEntryInput {
  shopId: number;
  customerId: number;
  kind: 'credit' | 'payment';
  amountPaise: number;
  note?: string | null;
  source: EntrySource;
  transcript?: string | null;
  /** Generated by the client when the draft is created, sent again on every retry of the confirm tap. */
  idempotencyKey: string;
  /** Payment only: the credit this was paid towards. */
  appliesToEntryId?: number | null;
}

export interface RecordResult { entry: Entry; duplicate: boolean }

/**
 * Append a credit or payment. Idempotent on (shopId, idempotencyKey):
 *  - same key + same content  -> returns the existing entry, duplicate: true (no double save)
 *  - same key + different content -> IDEMPOTENCY_CONFLICT (a client bug; never silently overwrite)
 */
export function recordEntry(db: DB, input: RecordEntryInput): RecordResult {
  if (input.kind !== 'credit' && input.kind !== 'payment') {
    throw new LedgerError('INVALID_INPUT', `kind must be credit or payment, got ${String(input.kind)}`);
  }
  const amount = assertEntryPaise(input.amountPaise);
  const note = input.note?.trim() || null;
  const appliesTo = input.appliesToEntryId ?? null;
  if (appliesTo !== null && input.kind !== 'payment') throw new LedgerError('INVALID_INPUT', 'only a payment can be paid towards an entry');
  return transaction(db, () => {
    const existing = byKey(db, input.shopId, input.idempotencyKey);
    if (existing) {
      const same = existing.customer_id === input.customerId && existing.kind === input.kind
        && existing.amount_paise === amount && existing.note === note && existing.applies_to_entry_id === appliesTo;
      if (!same) throw new LedgerError('IDEMPOTENCY_CONFLICT', 'idempotency key reused for a different entry');
      return { entry: existing, duplicate: true };
    }
    if (!getCustomer(db, input.shopId, input.customerId)) {
      throw new LedgerError('NOT_FOUND', `customer ${input.customerId} not found in shop ${input.shopId}`);
    }
    if (appliesTo !== null) {
      const target = db.prepare("SELECT 1 FROM entries WHERE id = ? AND shop_id = ? AND customer_id = ? AND kind = 'credit'")
        .get(appliesTo, input.shopId, input.customerId);
      if (!target) throw new LedgerError('INVALID_INPUT', `entry ${appliesTo} is not a credit of this customer`);
    }
    const entry = db.prepare(`
      INSERT INTO entries (shop_id, customer_id, kind, amount_paise, note, source, transcript, idempotency_key, applies_to_entry_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
    `).get(input.shopId, input.customerId, input.kind, amount, note, input.source,
      input.transcript ?? null, input.idempotencyKey, appliesTo) as unknown as Entry;
    return { entry, duplicate: false };
  });
}

/**
 * Correct a mistake by appending a reversal. The original stays visible in history
 * (to both shopkeeper and customer), so nothing ever disappears.
 */
export function reverseEntry(db: DB, input: { shopId: number; entryId: number; idempotencyKey: string; note?: string | null }): RecordResult {
  const note = input.note?.trim() || null;
  return transaction(db, () => {
    const existing = byKey(db, input.shopId, input.idempotencyKey);
    if (existing) {
      if (existing.kind !== 'reversal' || existing.reverses_entry_id !== input.entryId) {
        throw new LedgerError('IDEMPOTENCY_CONFLICT', 'idempotency key reused for a different entry');
      }
      return { entry: existing, duplicate: true };
    }
    const original = db.prepare('SELECT * FROM entries WHERE id = ? AND shop_id = ?').get(input.entryId, input.shopId) as Entry | undefined;
    if (!original) throw new LedgerError('NOT_FOUND', `entry ${input.entryId} not found`);
    if (original.kind === 'reversal') throw new LedgerError('INVALID_INPUT', 'a reversal cannot itself be reversed; record a new entry instead');
    const already = db.prepare('SELECT 1 FROM entries WHERE reverses_entry_id = ?').get(original.id);
    if (already) throw new LedgerError('ALREADY_REVERSED', `entry ${original.id} is already reversed`);
    const entry = db.prepare(`
      INSERT INTO entries (shop_id, customer_id, kind, amount_paise, note, reverses_entry_id, source, idempotency_key)
      VALUES (?, ?, 'reversal', ?, ?, ?, 'manual', ?) RETURNING *
    `).get(original.shop_id, original.customer_id, original.amount_paise, note, original.id, input.idempotencyKey) as unknown as Entry;
    return { entry, duplicate: false };
  });
}

export function getBalancePaise(db: DB, customerId: number): number {
  const row = db.prepare('SELECT COALESCE(SUM(delta_paise), 0) AS b FROM entry_deltas WHERE customer_id = ?').get(customerId) as { b: number };
  return row.b;
}

export interface AccountSummary {
  balance_paise: number;
  /** Totals after reversals: what the customer actually took and actually paid. */
  credit_total_paise: number;
  paid_total_paise: number;
  last_payment: { amount_paise: number; created_at: string } | null;
  last_credit: { amount_paise: number; note: string | null; created_at: string } | null;
}

/** Facts for answering "has Ravi paid?" — read straight from the ledger, never from the AI. */
export function getAccountSummary(db: DB, shopId: number, customerId: number): AccountSummary {
  const live = `FROM entries e WHERE e.shop_id = ? AND e.customer_id = ? AND e.kind = ?
    AND NOT EXISTS (SELECT 1 FROM entries r WHERE r.reverses_entry_id = e.id)`;
  const total = (kind: string) =>
    (db.prepare(`SELECT COALESCE(SUM(e.amount_paise), 0) AS t ${live}`).get(shopId, customerId, kind) as { t: number }).t;
  const last = (kind: string) =>
    db.prepare(`SELECT e.amount_paise, e.note, e.created_at ${live} ORDER BY e.id DESC LIMIT 1`).get(shopId, customerId, kind) as
      { amount_paise: number; note: string | null; created_at: string } | undefined;
  const lp = last('payment');
  const lc = last('credit');
  return {
    balance_paise: getBalancePaise(db, customerId),
    credit_total_paise: total('credit'),
    paid_total_paise: total('payment'),
    last_payment: lp ? { amount_paise: lp.amount_paise, created_at: lp.created_at } : null,
    last_credit: lc ? { amount_paise: lc.amount_paise, note: lc.note, created_at: lc.created_at } : null,
  };
}

/**
 * The same customer, kind and amount saved in the last few minutes and not undone:
 * probably the shopkeeper said the same thing twice. The draft warns; it never blocks.
 */
export function findRecentSame(db: DB, shopId: number, customerId: number, kind: 'credit' | 'payment', amountPaise: number, withinMinutes = 15): Entry | undefined {
  return db.prepare(`
    SELECT * FROM entries e
    WHERE e.shop_id = ? AND e.customer_id = ? AND e.kind = ? AND e.amount_paise = ?
      AND e.created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)
      AND NOT EXISTS (SELECT 1 FROM entries r WHERE r.reverses_entry_id = e.id)
    ORDER BY e.id DESC LIMIT 1
  `).get(shopId, customerId, kind, amountPaise, `-${withinMinutes} minutes`) as Entry | undefined;
}

export interface OpenCredit { id: number; amount_paise: number; note: string | null; created_at: string; paid_towards_paise: number; remaining_paise: number }

/** Credits not undone, newest first, with how much has been paid towards each. */
export function getCredits(db: DB, shopId: number, customerId: number, limit = 30): OpenCredit[] {
  return (db.prepare(`
    SELECT e.id, e.amount_paise, e.note, e.created_at,
      COALESCE((SELECT SUM(p.amount_paise) FROM entries p WHERE p.applies_to_entry_id = e.id
        AND NOT EXISTS (SELECT 1 FROM entries r WHERE r.reverses_entry_id = p.id)), 0) AS paid_towards_paise
    FROM entries e
    WHERE e.shop_id = ? AND e.customer_id = ? AND e.kind = 'credit'
      AND NOT EXISTS (SELECT 1 FROM entries r WHERE r.reverses_entry_id = e.id)
    ORDER BY e.id DESC LIMIT ?
  `).all(shopId, customerId, limit) as any[]).map((r) => ({ ...r, remaining_paise: Math.max(0, r.amount_paise - r.paid_towards_paise) }));
}

export interface BillLine {
  id: number; kind: 'credit' | 'payment'; amount_paise: number; note: string | null; created_at: string;
  /** credit: paid towards it so far (by payments that named it). */
  paid_towards_paise: number;
  /** payment: the credit it was paid towards. */
  applies_to: { id: number; amount_paise: number; note: string | null; created_at: string } | null;
}
export interface Bill {
  /** Owed before the first line (negative = advance carried in; 0 when the bill starts from a clean slate). */
  opening_paise: number;
  lines: BillLine[]; // oldest first
  taken_paise: number;
  paid_paise: number;
  balance_paise: number;
}

/**
 * What the customer owes and why: every entry since the account was last settled (balance at or
 * below zero), leaving out undone entries and their corrections. Pure arithmetic over the ledger.
 */
export function getBill(db: DB, shopId: number, customerId: number): Bill {
  const rows = db.prepare(`
    SELECT e.id, e.kind, e.amount_paise, e.note, e.created_at, e.applies_to_entry_id,
      a.amount_paise AS a_amount, a.note AS a_note, a.created_at AS a_at
    FROM entries e LEFT JOIN entries a ON a.id = e.applies_to_entry_id
    WHERE e.shop_id = ? AND e.customer_id = ? AND e.kind IN ('credit', 'payment')
      AND NOT EXISTS (SELECT 1 FROM entries r WHERE r.reverses_entry_id = e.id)
    ORDER BY e.id
  `).all(shopId, customerId) as any[];
  let running = 0, cut = -1, opening = 0;
  rows.forEach((r, i) => {
    running += r.kind === 'credit' ? r.amount_paise : -r.amount_paise;
    if (running <= 0) { cut = i; opening = running; }
  });
  const open = rows.slice(cut + 1);
  const paidTowards = new Map<number, number>();
  for (const r of rows) if (r.applies_to_entry_id) paidTowards.set(r.applies_to_entry_id, (paidTowards.get(r.applies_to_entry_id) ?? 0) + r.amount_paise);
  const lines: BillLine[] = open.map((r) => ({
    id: r.id, kind: r.kind, amount_paise: r.amount_paise, note: r.note, created_at: r.created_at,
    paid_towards_paise: r.kind === 'credit' ? paidTowards.get(r.id) ?? 0 : 0,
    applies_to: r.applies_to_entry_id ? { id: r.applies_to_entry_id, amount_paise: r.a_amount, note: r.a_note, created_at: r.a_at } : null,
  }));
  const taken = lines.filter((l) => l.kind === 'credit').reduce((a, l) => a + l.amount_paise, 0);
  const paid = lines.filter((l) => l.kind === 'payment').reduce((a, l) => a + l.amount_paise, 0);
  return { opening_paise: opening, lines, taken_paise: taken, paid_paise: paid, balance_paise: opening + taken - paid };
}

export interface StatementLine extends Entry { delta_paise: number; running_balance_paise: number; reversed: boolean }
export interface Statement {
  shop: { name: string; upi_vpa: string | null };
  customer: { name: string; address: string | null };
  balance_paise: number;
  entries: StatementLine[]; // newest first
}

/** Everything the customer's private link shows. Looked up only by the unguessable token. */
export function getStatementByToken(db: DB, shareToken: string): Statement | undefined {
  const c = db.prepare(`
    SELECT c.id, c.name, c.address, s.name AS shop_name, s.upi_vpa
    FROM customers c JOIN shops s ON s.id = c.shop_id WHERE c.share_token = ?
  `).get(shareToken) as { id: number; name: string; address: string | null; shop_name: string; upi_vpa: string | null } | undefined;
  if (!c) return undefined;
  const rows = db.prepare(`
    SELECT d.*, EXISTS (SELECT 1 FROM entries r WHERE r.reverses_entry_id = d.id) AS reversed
    FROM entry_deltas d WHERE d.customer_id = ? ORDER BY d.id
  `).all(c.id) as any[];
  let running = 0;
  const lines: StatementLine[] = rows.map((r) => {
    running += r.delta_paise;
    return { ...r, reversed: r.reversed === 1, running_balance_paise: running };
  });
  return {
    shop: { name: c.shop_name, upi_vpa: c.upi_vpa },
    customer: { name: c.name, address: c.address },
    balance_paise: running,
    entries: lines.reverse(),
  };
}

// ---------- helpers ----------

function byKey(db: DB, shopId: number, key: string): Entry | undefined {
  return db.prepare('SELECT * FROM entries WHERE shop_id = ? AND idempotency_key = ?').get(shopId, key) as Entry | undefined;
}

function isUniqueViolation(err: unknown, column: string): boolean {
  return err instanceof Error && err.message.includes('UNIQUE constraint failed') && err.message.includes(column);
}
