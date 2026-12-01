# Voice Khata 📒

**A voice-first credit notebook ("khata") for small shops.** The shopkeeper says *"Ravi anna ku 250, rice oil"* in Tamil, Tanglish or English, taps ✓, and it's saved. Each customer gets a link that shows their **live** balance with a **Pay by UPI** button. The shopkeeper can also ask *"Ravi paid pannitaana?"* and hear the answer, worked out from the database.

Most kirana shops, tea stalls and milk sellers in India still track credit in a paper notebook: pages get lost, entries are forgotten, and customers argue about what they owe. Existing apps are type-first, and many shopkeepers don't type comfortably. Voice Khata is **voice-first, in Tamil and Tanglish, and works offline**.

## Features

- **Speak or type an entry.** Speech-to-text, then AI turns the words into a draft (customer, amount, credit or payment, items). Nothing is saved until the shopkeeper confirms.
- **Ask questions by voice:** "Ravi balance evlo?", "Ravi paid pannitaana?", "yaar yaar pay pannala", "inniki evlo collect aachu", "10 naal mela pending yaar". Answers are spoken back in Tamil or English.
- **Customer link:** live balance and history, Pay by UPI, play the voice note or see the bill photo behind each entry, and an **"I've paid"** button the shop confirms.
- **Reminders:** a list of customers whose dues are older than N days, each with a polite WhatsApp message ready to send.
- **Proof:** the voice clip and an optional bill photo are attached to each entry, and deleted automatically after the account is settled.
- **Works offline:** entries made without network wait on the phone and sync later, never twice. Installable as an app (PWA).
- **Live:** every phone and every open customer link updates the moment something changes (Socket.IO).

## How the parts fit

```
Shopkeeper speaks ─▶ phone's own speech recognition (free, ta-IN / en-IN) ─▶ /api/assistant/text
              └─ (browser without it) record clip ─▶ /api/assistant/voice
                     ├─ clip saved as proof (media)
                     └─ speech-to-text: Sarvam Saaras (optional) ─▶ Groq Whisper (free)
Text ─▶ understand: Groq Llama → JSON, checked with zod ─(fails)─▶ built-in rules
                          ├─ entry  → draft → shopkeeper taps ✓ → POST /api/entries (ledger)
                          └─ question → one fixed SQL query → answer (EN + TA), spoken aloud
Ledger write ─▶ Socket.IO "changed" ─▶ shop phones + that customer's open link refetch
```

**The AI never touches the database.** It only fills in a fixed JSON shape (`backend/src/modules/assistant/intent.ts`). Every fact in an answer comes from a parameterised SQL query (`answers.ts`), so a wrong or manipulated AI reply can't invent a balance.

## How money is kept correct

All money logic is in [`backend/src/modules/entries/ledger.ts`](backend/src/modules/entries/ledger.ts).

- **Integer paise, never floats.** "₹250.50" is parsed from the string into `25050`.
- **Append-only.** Entries are never edited or deleted. A mistake is fixed with a `REVERSAL` entry pointing at the original, and a `UNIQUE` constraint means an entry can only be cancelled once.
- **Row locking.** Each write locks the customer row (`SELECT … FOR UPDATE`) in one transaction, inserts the entry and updates the cached balance.
- **Idempotency keys.** Every action carries a unique key, and `UNIQUE (shop_id, idempotency_key)` makes retries, double taps and offline re-sends return the first entry. A customer's "I've paid" claim uses its own id as the key, so confirming twice records one payment.
- **The database checks itself.** `CHECK` constraints reject an entry whose signed amount doesn't match its type.
- **Tested under concurrency** against real PostgreSQL. 50 simultaneous writes leave the balance exactly equal to the sum of history. 20 simultaneous retries of one key create one entry. 3 simultaneous confirms of one claim create one payment.

## Storage estimate

| | Size | Per busy shop per year (100 entries/day) |
|---|---|---|
| Ledger entry (text row) | ~0.5 KB | ~18 MB |
| Voice clip (4 s Opus at 24 kbps) | ~10 KB | ~365 MB before retention |
| Bill photo (WebP, 1000 px, compressed on the phone) | ~100–200 KB | depends on use |

Media is kept only while it is useful as proof. A background job, which takes a Postgres advisory lock so only one server runs it, deletes clips that were never confirmed after 1 day, and proof for settled accounts after 90 days. The money record is kept forever. Media sits behind a small storage module (`media.ts`), so it can move from Postgres to S3 or Cloudflare R2 without touching other code.

## Why these AI providers

The whole app runs on **free** AI: one Groq key (free plan) is all it needs.

| Step | Choice | Why |
|---|---|---|
| Speech → text | **The phone's built-in recognition** (Web Speech API, Tamil or English) | Free, no key, good Tamil; the server only ever receives text |
| Speech → text, fallback | **Groq Whisper** (free); optional **Sarvam Saaras** | For browsers without built-in recognition. Sarvam is the most accurate for Tanglish, but is paid per use after free credits, so it's optional |
| Text → JSON | **Groq** (Llama) | Free plan, fast, doesn't train on customer data; validated with zod plus one corrective retry; writes Tamil-script names in English letters |
| Fallback | Built-in rules + Tamil-script name matching | The app keeps working with no keys, when a provider is down, or when free limits run out |

## Tech

- **Backend:** Node.js, Express 5, TypeScript, PostgreSQL (plain SQL with `pg`), Socket.IO, Zod, JWT
- **Frontend:** React 19, TypeScript, Vite, TanStack Query, MediaRecorder, Web Speech (spoken answers), service worker
- **Tests:** 46 Vitest + Supertest tests against real PostgreSQL, with mocked AI providers and real sockets; GitHub Actions CI

## Run locally

```bash
createdb khata && createdb khata_test     # PostgreSQL 14+
cd backend && cp .env.example .env         # add GROQ_API_KEY (free) for AI reading (optional)
npm install && npm run dev                 # API on :4000, applies SQL migrations
npm test
cd ../frontend && npm install && npm run dev   # app on :5173
```

Without AI keys, typing in the assistant still works using the built-in rules, and voice shows a clear "not switched on" message.

## Deploy (Render, free)

1. On render.com: **New → Blueprint →** pick this repo. `render.yaml` creates the web service and a Postgres database.
2. In the service's **Environment**, add `GROQ_API_KEY` (free at console.groq.com/keys). `SARVAM_API_KEY` is optional.
3. Open the URL Render gives you. The same service serves the app and the API.

Note: Render's free Postgres expires after a period. For a long-lived demo, use a free Neon database and set `DATABASE_URL` to it.
