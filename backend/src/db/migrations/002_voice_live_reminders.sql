-- Weeks 2-4: voice/photo proof, customer payment claims, reminders.

-- Voice clips and bill photos. Stored in Postgres (bytea) to keep hosting to one
-- free database; the storage module hides this so it can move to object storage
-- (S3/R2) later without touching callers. Rows are deleted by the retention job.
CREATE TABLE media (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id     uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('VOICE', 'PHOTO')),
  mime        text NOT NULL,
  size_bytes  int  NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 2000000),
  data        bytea NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX media_shop_time ON media (shop_id, created_at);

ALTER TABLE entries
  ADD COLUMN voice_media_id uuid REFERENCES media(id) ON DELETE SET NULL,
  ADD COLUMN photo_media_id uuid REFERENCES media(id) ON DELETE SET NULL;
ALTER TABLE entries DROP COLUMN voice_url, DROP COLUMN photo_url;
CREATE INDEX entries_voice_media ON entries (voice_media_id) WHERE voice_media_id IS NOT NULL;
CREATE INDEX entries_photo_media ON entries (photo_media_id) WHERE photo_media_id IS NOT NULL;

-- "I've paid ₹X" sent by the customer from their link. Money only moves when the
-- shop confirms it, which records a normal PAYMENT entry.
CREATE TABLE payment_claims (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id       uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  customer_id   uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  amount_paise  bigint NOT NULL CHECK (amount_paise > 0),
  upi_ref       text,
  status        text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CONFIRMED', 'REJECTED')),
  entry_id      uuid REFERENCES entries(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz
);
-- At most one open claim per customer.
CREATE UNIQUE INDEX payment_claims_one_pending ON payment_claims (customer_id) WHERE status = 'PENDING';
CREATE INDEX payment_claims_shop ON payment_claims (shop_id, status, created_at DESC);

-- Reminders: the shop chooses after how many days a due balance needs a nudge.
ALTER TABLE shops ADD COLUMN reminder_after_days int NOT NULL DEFAULT 7 CHECK (reminder_after_days BETWEEN 1 AND 90);
ALTER TABLE customers ADD COLUMN last_reminded_at timestamptz;

-- Background jobs that must run on only one server at a time record their last run here.
CREATE TABLE job_runs (
  name        text PRIMARY KEY,
  last_run_at timestamptz NOT NULL,
  last_result jsonb
);
