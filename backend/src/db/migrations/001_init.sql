-- Voice Khata: a credit ledger ("khata") for small shops.
--
-- Money rules:
-- * Amounts are whole paise (integers), never floats.
-- * Entries are append-only. A mistake is fixed with a REVERSAL entry that
--   points at the original; nothing is edited or deleted.
-- * customers.balance_paise caches the sum of the customer's entry deltas. It is
--   updated in the same transaction as each new entry, while the customer row is
--   locked (SELECT ... FOR UPDATE). Tests check it always equals the sum of history.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE shops (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  owner_name    text NOT NULL CHECK (length(owner_name) BETWEEN 1 AND 80),
  phone         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  upi_id        text,            -- e.g. murugan@okaxis, where customers pay
  language      text NOT NULL DEFAULT 'ta' CHECK (language IN ('ta', 'en')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE customers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id       uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  name_key      text NOT NULL,   -- lower-cased, trimmed name for matching
  note          text,            -- tells two "Ravi"s apart, e.g. "Gandhi Street"
  phone         text,
  public_token  text NOT NULL UNIQUE, -- secret for the customer's read-only link
  balance_paise bigint NOT NULL DEFAULT 0, -- positive = customer owes the shop
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customers_shop_name ON customers (shop_id, name_key);
CREATE INDEX customers_shop_balance ON customers (shop_id, balance_paise DESC);

CREATE TYPE entry_type AS ENUM ('CREDIT', 'PAYMENT', 'REVERSAL');
CREATE TYPE entry_source AS ENUM ('TYPED', 'VOICE', 'PHOTO');

CREATE TABLE entries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id         uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  customer_id     uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  type            entry_type NOT NULL,
  amount_paise    bigint NOT NULL CHECK (amount_paise > 0),
  -- Signed effect on the balance: +amount for CREDIT, -amount for PAYMENT,
  -- minus the original's delta for REVERSAL.
  delta_paise     bigint NOT NULL,
  items           text[] NOT NULL DEFAULT '{}',
  note            text,
  source          entry_source NOT NULL DEFAULT 'TYPED',
  transcript      text,          -- what was said, for voice entries
  voice_url       text,          -- clip in object storage (week 2+)
  photo_url       text,          -- bill photo in object storage (week 4)
  -- For REVERSAL: the entry it cancels. UNIQUE, so an entry can be reversed only once.
  reverses_id     uuid UNIQUE REFERENCES entries(id),
  -- Sent by the client. The same key twice returns the first entry, so retries
  -- and offline sync never record a payment twice.
  idempotency_key text NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, idempotency_key),
  CHECK ((type = 'REVERSAL') = (reverses_id IS NOT NULL)),
  CHECK (
    (type = 'CREDIT'  AND delta_paise = amount_paise) OR
    (type = 'PAYMENT' AND delta_paise = -amount_paise) OR
    (type = 'REVERSAL' AND abs(delta_paise) = amount_paise)
  )
);
CREATE INDEX entries_customer_time ON entries (customer_id, occurred_at DESC);
CREATE INDEX entries_shop_time ON entries (shop_id, occurred_at DESC);
