# Voice Khata 📒

**A voice-first credit notebook ("khata") for small shops.** The shopkeeper speaks or types *"Ravi, 250 rupees, rice and oil"*, the entry is saved, and the customer gets a link showing their live balance with a **Pay by UPI** button.

Most kirana shops, tea stalls and milk sellers in India still track credit in a paper notebook: pages get lost, entries are forgotten, and customers argue about what they owe. Existing apps are type-first; many shopkeepers don't type comfortably. Voice Khata is built **voice-first, in Tamil and Tanglish**, and offline-friendly.

## Status

| Week | Scope | Status |
|---|---|---|
| 1 | Ledger core: shops, customers, credits/payments, cancellations, balances, daily summary, customer link + UPI | ✅ Done |
| 2 | Voice entry: speech-to-text (Sarvam Saaras), AI extraction to JSON (Groq), customer-name matching, confirm-before-save | ⏳ Next |
| 3 | Voice questions ("Ravi paid pannitaana?") answered from the database; live updates with Socket.IO | Planned |
| 4 | Reminders (BullMQ), offline sync, voice/photo proof with retention, deploy | Planned |

## How money is kept correct

All money logic lives in [`backend/src/modules/entries/ledger.ts`](backend/src/modules/entries/ledger.ts).

- **Integer paise, never floats.** "₹250.50" is parsed from the string into `25050`.
- **Append-only ledger.** Entries are never edited or deleted. A mistake is fixed with a `REVERSAL` entry that points at the original; a `UNIQUE` constraint means an entry can only be cancelled once.
- **Row locking.** Every write locks the customer row (`SELECT … FOR UPDATE`) inside one transaction, then inserts the entry and updates the cached balance. Concurrent writes for the same customer run one after another.
- **Idempotency keys.** Each user action sends a unique key; `UNIQUE (shop_id, idempotency_key)` means a retried request (double tap, flaky network, offline sync) returns the first entry instead of recording it twice.
- **The database checks itself.** `CHECK` constraints reject an entry whose signed delta doesn't match its type.
- **Tested under concurrency** against a real PostgreSQL: 50 simultaneous credits/payments leave the cached balance exactly equal to the sum of history; 20 simultaneous retries with one key create exactly one entry.

Other details:
- **"Pending for N days"** uses first-in-first-out: payments clear the oldest credits first (a window-function query).
- **Name matching** understands how shopkeepers say names: "Ravi anna", "Selvam bro", "lakshmi akka" → the right customer; two customers called Ravi → "which Ravi?".
- **Customer links** are unguessable tokens (rotatable), rate-limited, and expose only that customer's entries — no internal IDs.

## Tech

- **Backend:** Node.js, Express 5, TypeScript, PostgreSQL (plain SQL with `pg`), Zod validation, JWT auth
- **Frontend:** React 19, TypeScript, Vite, TanStack Query — mobile-first
- **Tests:** Vitest + Supertest against a real PostgreSQL; GitHub Actions CI

## Run locally

```bash
# 1. Database
createdb khata && createdb khata_test   # or use Docker: postgres:16

# 2. API (http://localhost:4000/api)
cd backend
cp .env.example .env      # set DATABASE_URL
npm install
npm run dev               # applies SQL migrations on start
npm test                  # needs TEST_DATABASE_URL or the default local khata_test

# 3. App (http://localhost:5173)
cd ../frontend
npm install
npm run dev               # proxies /api to localhost:4000
```

## API (Week 1)

| Method | Path | What |
|---|---|---|
| POST | `/api/auth/register`, `/api/auth/login` | Shop account (mobile number + password) |
| GET/PATCH | `/api/auth/me` | Shop profile, UPI ID |
| GET/POST | `/api/customers` | List (sorted by balance, searchable) / add |
| GET | `/api/customers/match?name=Ravi%20anna` | Which customer a spoken name means |
| GET/PATCH | `/api/customers/:id` | Balance + full history |
| POST | `/api/customers/:id/rotate-link` | New secret link for the customer |
| POST | `/api/entries` | Record a credit or payment (idempotent) |
| POST | `/api/entries/:id/reverse` | Cancel an entry (adds a reversal) |
| GET | `/api/summary` | Today: given on credit, collected, total outstanding, top owing |
| GET | `/api/public/c/:token` | The customer's read-only khata + UPI link |
