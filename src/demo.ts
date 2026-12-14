// A ready-made shop for the public demo, so the link opens into a real khata with customers,
// history and balances instead of an empty "set up your shop" form.
//
// Turned on with DEMO_SEED=1. The free hosting plan has no disk, so the notebook is wiped whenever
// the server sleeps — seeding runs at every startup and puts the demo straight back. Nobody's real
// records are touched: a real shopkeeper still creates their own shop and never sees this one.
import { hashToken } from './auth.ts';
import { createShop, nameKey } from './ledger.ts';
import { transaction, type DB } from './db.ts';
import { randomBytes } from 'node:crypto';

/** Fixed, so the Try the demo button keeps working after every restart. Matches the vk_ token shape. */
export const DEMO_TOKEN = 'vk_demo0000000000000000000000000000';
export const DEMO_SHOP_NAME = 'Saravana Stores (demo)';
export const DEMO_UPI = 'saravanastores@okaxis';

/** A customer and the entries on their account, as days-ago offsets so the history always looks recent. */
interface Row {
  name: string;
  phone: string;
  entries: Array<{
    daysAgo: number;
    kind: 'credit' | 'payment';
    rupees: number;
    note?: string;
    /** Index into this customer's earlier entries: a payment made against that specific item. */
    appliesTo?: number;
    source?: 'voice' | 'manual';
    transcript?: string;
  }>;
}

// Written so the demo shows off what the app can answer: an item-linked part payment, a fully
// settled account, a big debtor, and something taken today (so "inniku evlo vasool" has an answer).
const ROWS: Row[] = [
  {
    name: 'ரவி அண்ணா', phone: '9876543210',
    entries: [
      { daysAgo: 6, kind: 'credit', rupees: 250, note: 'அரிசி', source: 'voice', transcript: 'Ravi anna ku 250 arisi' },
      { daysAgo: 4, kind: 'credit', rupees: 60, note: 'பால்', source: 'voice', transcript: 'Ravi anna ku 60 paal' },
      { daysAgo: 2, kind: 'payment', rupees: 200, source: 'voice', transcript: 'Ravi anna 200 kuduthaar' },
    ],
  },
  {
    name: 'Lakshmi akka', phone: '9840012345',
    entries: [
      { daysAgo: 10, kind: 'credit', rupees: 500, note: 'அரிசி', source: 'voice', transcript: 'Lakshmi akka ku 500 arisi' },
      // Half of the rice, linked to it: this is what makes the bill read "அரிசி ₹500-க்கு பாதி".
      { daysAgo: 5, kind: 'payment', rupees: 250, note: 'அரிசி ₹500-க்கு பாதி கொடுத்தார்', appliesTo: 0, source: 'voice', transcript: 'Lakshmi akka arisi ku paadhi kuduthaar' },
      { daysAgo: 1, kind: 'credit', rupees: 120, note: 'சக்கரை', source: 'voice', transcript: 'Lakshmi akka ku 120 sakkarai' },
    ],
  },
  {
    // Settled in full: shows the "fully paid" state and that a zero balance still keeps its history.
    name: 'Murugan', phone: '9791122334',
    entries: [
      { daysAgo: 12, kind: 'credit', rupees: 800, note: 'மளிகை' },
      { daysAgo: 3, kind: 'payment', rupees: 800, source: 'voice', transcript: 'Murugan kanakku settle pannitaar' },
    ],
  },
  {
    // The biggest debtor, so "yaaru romba baaki?" has a clear answer.
    name: 'Selvi akka', phone: '9445566778',
    entries: [
      { daysAgo: 20, kind: 'credit', rupees: 1200, note: 'மளிகை சாமான்' },
      { daysAgo: 14, kind: 'payment', rupees: 300 },
      { daysAgo: 7, kind: 'payment', rupees: 300 },
    ],
  },
  { name: 'Fathima', phone: '9003344556', entries: [{ daysAgo: 0, kind: 'credit', rupees: 150, note: 'எண்ணெய்', source: 'voice', transcript: 'Fathima ku 150 ennai' }] },
  { name: 'Karthik', phone: '9962233445', entries: [{ daysAgo: 0, kind: 'credit', rupees: 90, note: 'டீ தூள்', source: 'voice', transcript: 'Karthik ku 90 tea thool' }] },
];

/** Is the demo shop already in this database? */
export function demoExists(db: DB): boolean {
  const row = db.prepare('SELECT id FROM shops WHERE owner_token_hash = ?').get(hashToken(DEMO_TOKEN)) as { id: number } | undefined;
  return !!row;
}

/**
 * Create the demo shop if it isn't there. Safe to call on every startup: it does nothing once the
 * shop exists, so a restart that kept its disk won't pile up duplicates.
 * Returns the demo token, or null if seeding failed (never fatal — the app runs fine without it).
 */
export function seedDemo(db: DB, log: (s: string) => void = () => {}): string | null {
  try {
    if (demoExists(db)) return DEMO_TOKEN;

    // One transaction for the whole seed: a failure half way through must leave NO demo shop
    // behind, or demoExists() would see it next startup and skip the repair. Customers are
    // inserted directly rather than through addCustomer(), which opens a transaction of its own
    // and cannot nest inside this one.
    return transaction(db, () => {
      const shop = createShop(db, { name: DEMO_SHOP_NAME, upiVpa: DEMO_UPI });
      db.prepare('UPDATE shops SET owner_token_hash = ? WHERE id = ?').run(hashToken(DEMO_TOKEN), shop.id);

      const addPerson = db.prepare(
        'INSERT INTO customers (shop_id, name, name_key, phone, share_token) VALUES (?, ?, ?, ?, ?) RETURNING id',
      );
      // created_at is set explicitly so the history is spread over recent weeks. Each strftime
      // modifier is its own argument — SQLite ignores a combined "-6 days -2 hours" string and
      // returns NULL, which the NOT NULL constraint then rejects.
      const insert = db.prepare(`
        INSERT INTO entries (shop_id, customer_id, kind, amount_paise, note, source, transcript, idempotency_key, applies_to_entry_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now',?,?))
        RETURNING id
      `);

      let entries = 0;
      for (const [c, row] of ROWS.entries()) {
        const person = addPerson.get(
          shop.id, row.name, nameKey(row.name), row.phone, randomBytes(16).toString('base64url'),
        ) as { id: number };
        const ids: number[] = [];
        for (const [e, item] of row.entries.entries()) {
          const got = insert.get(
            shop.id, person.id, item.kind, item.rupees * 100, item.note ?? null,
            item.source ?? 'manual', item.transcript ?? null,
            `demo-${c}-${e}`,
            item.appliesTo === undefined ? null : ids[item.appliesTo] ?? null,
            `-${item.daysAgo} days`,
            // Hours apart as well as days, so entries made on the same day keep their order.
            `-${(row.entries.length - e) * 2} hours`,
          ) as { id: number };
          ids.push(got.id);
          entries++;
        }
      }
      log(`demo shop ready: ${ROWS.length} customers, ${entries} entries`);
      return DEMO_TOKEN;
    });
  } catch (e) {
    log(`demo shop could not be created: ${String(e)}`);
    return null;
  }
}
