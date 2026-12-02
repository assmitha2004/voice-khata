import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { MAX_ENTRY_PAISE } from './money.ts';

const NOW = `(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;

/**
 * Schema migrations, applied in order and tracked with PRAGMA user_version.
 * Never edit a released migration; append a new one.
 *
 * Correctness rules enforced *in the database*, not just in app code:
 *  - STRICT tables: amount_paise can only ever hold an INTEGER (1.5 is rejected).
 *  - entries are append-only: UPDATE and DELETE abort via triggers.
 *  - (shop_id, idempotency_key) is UNIQUE: the same confirm tap can't save twice.
 *  - a reversal must point at a non-reversal entry of the same customer, same amount,
 *    and each entry can be reversed at most once (UNIQUE reverses_entry_id).
 */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE shops (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL CHECK (length(trim(name)) > 0),
    upi_vpa     TEXT,
    created_at  TEXT NOT NULL DEFAULT ${NOW}
  ) STRICT;

  CREATE TABLE customers (
    id           INTEGER PRIMARY KEY,
    shop_id      INTEGER NOT NULL REFERENCES shops(id),
    name         TEXT NOT NULL CHECK (length(trim(name)) > 0),
    name_key     TEXT NOT NULL,
    phone        TEXT,
    share_token  TEXT NOT NULL UNIQUE,
    created_at   TEXT NOT NULL DEFAULT ${NOW},
    UNIQUE (shop_id, name_key)
  ) STRICT;

  CREATE TABLE entries (
    id                 INTEGER PRIMARY KEY,
    shop_id            INTEGER NOT NULL REFERENCES shops(id),
    customer_id        INTEGER NOT NULL REFERENCES customers(id),
    kind               TEXT NOT NULL CHECK (kind IN ('credit', 'payment', 'reversal')),
    amount_paise       INTEGER NOT NULL CHECK (amount_paise > 0 AND amount_paise <= ${MAX_ENTRY_PAISE}),
    note               TEXT,
    reverses_entry_id  INTEGER UNIQUE REFERENCES entries(id),
    source             TEXT NOT NULL CHECK (source IN ('voice', 'manual')),
    transcript         TEXT,
    idempotency_key    TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
    created_at         TEXT NOT NULL DEFAULT ${NOW},
    UNIQUE (shop_id, idempotency_key),
    CHECK ((kind = 'reversal') = (reverses_entry_id IS NOT NULL))
  ) STRICT;

  CREATE INDEX entries_by_customer ON entries (customer_id, id);

  CREATE TRIGGER entries_no_update BEFORE UPDATE ON entries
  BEGIN SELECT RAISE(ABORT, 'entries are append-only'); END;

  CREATE TRIGGER entries_no_delete BEFORE DELETE ON entries
  BEGIN SELECT RAISE(ABORT, 'entries are append-only'); END;

  CREATE TRIGGER entries_customer_in_shop BEFORE INSERT ON entries
  BEGIN
    SELECT RAISE(ABORT, 'customer does not belong to shop')
    WHERE NOT EXISTS (SELECT 1 FROM customers c WHERE c.id = NEW.customer_id AND c.shop_id = NEW.shop_id);
  END;

  CREATE TRIGGER entries_reversal_valid BEFORE INSERT ON entries WHEN NEW.kind = 'reversal'
  BEGIN
    SELECT RAISE(ABORT, 'reversal must match an existing non-reversal entry of the same customer')
    WHERE NOT EXISTS (
      SELECT 1 FROM entries o
      WHERE o.id = NEW.reverses_entry_id
        AND o.shop_id = NEW.shop_id
        AND o.customer_id = NEW.customer_id
        AND o.amount_paise = NEW.amount_paise
        AND o.kind <> 'reversal'
    );
  END;

  -- Signed effect of each entry on what the customer owes the shop.
  -- credit (goods taken on khata) = +, payment = -, reversal = minus the original's effect.
  CREATE VIEW entry_deltas AS
  SELECT e.*,
         CASE e.kind
           WHEN 'credit'  THEN  e.amount_paise
           WHEN 'payment' THEN -e.amount_paise
           ELSE CASE o.kind WHEN 'credit' THEN -o.amount_paise ELSE o.amount_paise END
         END AS delta_paise
  FROM entries e
  LEFT JOIN entries o ON o.id = e.reverses_entry_id;

  -- A customer with history must never vanish (their entries reference them).
  CREATE TRIGGER customers_no_delete BEFORE DELETE ON customers
  BEGIN SELECT RAISE(ABORT, 'customers cannot be deleted'); END;
  `,
  // v2: shopkeeper login. Only a SHA-256 hash of the shop's secret token is stored.
  `
  ALTER TABLE shops ADD COLUMN owner_token_hash TEXT;
  CREATE UNIQUE INDEX shops_by_token ON shops (owner_token_hash);
  `,
  // v3: addresses tell apart customers with the same name ("Ravi anna, Gandhi street" vs "Ravi anna, market").
  // The same name is allowed again only with a different address. Rebuilding the table needs foreign keys
  // off (see migrate()); the triggers that mention customers are dropped and recreated around it.
  // Also: a payment can say which credit it pays towards ("half of the rice"), for explaining the balance.
  `
  DROP TRIGGER entries_customer_in_shop;
  DROP TRIGGER customers_no_delete;
  CREATE TABLE customers_v3 (
    id           INTEGER PRIMARY KEY,
    shop_id      INTEGER NOT NULL REFERENCES shops(id),
    name         TEXT NOT NULL CHECK (length(trim(name)) > 0),
    name_key     TEXT NOT NULL,
    address      TEXT,
    address_key  TEXT NOT NULL DEFAULT '',
    phone        TEXT,
    share_token  TEXT NOT NULL UNIQUE,
    created_at   TEXT NOT NULL DEFAULT ${NOW},
    UNIQUE (shop_id, name_key, address_key)
  ) STRICT;
  INSERT INTO customers_v3 (id, shop_id, name, name_key, phone, share_token, created_at)
    SELECT id, shop_id, name, name_key, phone, share_token, created_at FROM customers;
  DROP TABLE customers;
  ALTER TABLE customers_v3 RENAME TO customers;

  CREATE TRIGGER customers_no_delete BEFORE DELETE ON customers
  BEGIN SELECT RAISE(ABORT, 'customers cannot be deleted'); END;

  CREATE TRIGGER entries_customer_in_shop BEFORE INSERT ON entries
  BEGIN
    SELECT RAISE(ABORT, 'customer does not belong to shop')
    WHERE NOT EXISTS (SELECT 1 FROM customers c WHERE c.id = NEW.customer_id AND c.shop_id = NEW.shop_id);
  END;

  ALTER TABLE entries ADD COLUMN applies_to_entry_id INTEGER REFERENCES entries(id);

  CREATE TRIGGER entries_applies_to_valid BEFORE INSERT ON entries WHEN NEW.applies_to_entry_id IS NOT NULL
  BEGIN
    SELECT RAISE(ABORT, 'a payment can only apply to a credit of the same customer')
    WHERE NEW.kind <> 'payment' OR NOT EXISTS (
      SELECT 1 FROM entries o
      WHERE o.id = NEW.applies_to_entry_id AND o.shop_id = NEW.shop_id
        AND o.customer_id = NEW.customer_id AND o.kind = 'credit'
    );
  END;
  `,
  // v4: customers are told apart by their MOBILE NUMBER, not an address. Addresses are removed; one number
  // belongs to one customer in a shop (two people may share a name). If two customers somehow had the same
  // number, the older one keeps it and the newer one must have theirs added again.
  // openDb() saves a copy of the notebook before migrating (khata.db.before-v4), so nothing is lost.
  `
  DROP TRIGGER entries_customer_in_shop;
  DROP TRIGGER customers_no_delete;
  CREATE TABLE customers_v4 (
    id           INTEGER PRIMARY KEY,
    shop_id      INTEGER NOT NULL REFERENCES shops(id),
    name         TEXT NOT NULL CHECK (length(trim(name)) > 0),
    name_key     TEXT NOT NULL,
    phone        TEXT CHECK (phone IS NULL OR (length(phone) = 10 AND phone NOT GLOB '*[^0-9]*')),
    share_token  TEXT NOT NULL UNIQUE,
    created_at   TEXT NOT NULL DEFAULT ${NOW}
  ) STRICT;
  INSERT INTO customers_v4 (id, shop_id, name, name_key, phone, share_token, created_at)
    SELECT id, shop_id, name, name_key,
      CASE
        WHEN phone GLOB '[6-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]' THEN phone
        WHEN replace(replace(replace(phone, ' ', ''), '-', ''), '+', '') GLOB '91[6-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
          THEN substr(replace(replace(replace(phone, ' ', ''), '-', ''), '+', ''), 3)
        WHEN replace(replace(phone, ' ', ''), '-', '') GLOB '[6-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
          THEN replace(replace(phone, ' ', ''), '-', '')
        ELSE NULL
      END,
      share_token, created_at FROM customers;
  UPDATE customers_v4 SET phone = NULL
    WHERE phone IS NOT NULL AND id > (SELECT MIN(o.id) FROM customers_v4 o WHERE o.shop_id = customers_v4.shop_id AND o.phone = customers_v4.phone);
  DROP TABLE customers;
  ALTER TABLE customers_v4 RENAME TO customers;
  CREATE UNIQUE INDEX customers_by_phone ON customers (shop_id, phone) WHERE phone IS NOT NULL;
  CREATE INDEX customers_by_name ON customers (shop_id, name_key);

  CREATE TRIGGER customers_no_delete BEFORE DELETE ON customers
  BEGIN SELECT RAISE(ABORT, 'customers cannot be deleted'); END;

  CREATE TRIGGER entries_customer_in_shop BEFORE INSERT ON entries
  BEGIN
    SELECT RAISE(ABORT, 'customer does not belong to shop')
    WHERE NOT EXISTS (SELECT 1 FROM customers c WHERE c.id = NEW.customer_id AND c.shop_id = NEW.shop_id);
  END;
  `,
];

export type DB = DatabaseSync;

/** For tests: how many migrations there are, and building an old notebook (migrations up to `version`). */
export const MIGRATIONS_FOR_TEST = MIGRATIONS.length;
export function migrateTo(db: DB, version: number): void {
  for (let v = 0; v < version; v++) { db.exec(MIGRATIONS[v]!); db.exec(`PRAGMA user_version = ${v + 1}`); }
}

export function openDb(path = ':memory:'): DB {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  // About to change an existing notebook's tables: keep a copy of it as it was first.
  const { user_version: v } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (path !== ':memory:' && v > 0 && v < MIGRATIONS.length) {
    const copy = `${path}.before-v${MIGRATIONS.length}`;
    if (!existsSync(copy)) db.prepare('VACUUM INTO ?').run(copy);
  }
  migrate(db);
  return db;
}

export function migrate(db: DB): void {
  const { user_version: current } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (current >= MIGRATIONS.length) return;
  // Table rebuilds need foreign keys off (it can't change inside a transaction); every reference is checked after.
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    for (let v = current; v < MIGRATIONS.length; v++) {
      transaction(db, () => {
        db.exec(MIGRATIONS[v]!);
        const broken = db.prepare('PRAGMA foreign_key_check').all();
        if (broken.length) throw new Error(`migration ${v + 1} broke ${broken.length} references`);
        db.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

/** Run `fn` inside BEGIN IMMEDIATE … COMMIT, rolling back on any throw. */
export function transaction<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
