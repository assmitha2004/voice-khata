# Voice Khata

[![CI](https://github.com/assmitha2004/voice-khata/actions/workflows/ci.yml/badge.svg)](https://github.com/assmitha2004/voice-khata/actions/workflows/ci.yml)

A digital credit notebook (khata) for small shops. The shopkeeper speaks — *"Ravi anna ku 250, arisi"* — the app makes a draft entry, and one tap saves it. Each customer gets a private link with their balance, history and a Pay by UPI button.

## Live demo

<https://voice-khata-vsw9.onrender.com> — it opens with **Try the demo shop**: a ready-made shop with
six customers and a few weeks of entries, so there is nothing to set up. Speak or type
*"Ravi anna ku 250 arisi"* and watch the draft appear.

Two things about the free hosting plan, both deliberate trade-offs rather than bugs:

- **The notebook resets when the server sleeps** (the free plan has no disk). `DEMO_SEED=1` makes the
  app re-seed the demo shop at every startup, so the link is never empty — the reset is invisible to
  a visitor. A real shop sets `DATABASE_PATH` to a disk and never seeds.
- **It sleeps after 15 minutes idle** and takes about a minute to wake. `.github/workflows/keep-warm.yml`
  pings it through the day to avoid that. It is windowed on purpose: Render allows 750 free instance
  hours per workspace per month and suspends *every* free service when they run out, and a single
  always-on service uses 720–744 of them.

## Correctness rules
- Money is stored as **integer paise** (enforced by SQLite `STRICT` tables).
- Entries are **append-only** (UPDATE/DELETE blocked by triggers). Mistakes are fixed by a *reversal* that stays visible.
- **No double-saves**: every draft carries an idempotency key; the same key never saves twice.
- **The AI never decides numbers**: it only quotes the words it heard (`amount_text`); our code converts them to paise and rejects anything not in the speech.

### Measured, not just claimed

The rules above are guarantees, so they are tested as guarantees — real HTTP requests fired all at
once against the running server, then the balance checked to the paise (`test/concurrency.test.ts`):

| Race | Result |
|---|---|
| One Confirm re-sent **50 times at once** (flaky signal, repeated tap) | **1** entry saved, 49 answered `duplicate: true`, balance ₹250 — not ₹12,500 |
| **50 different entries** in flight together | all 50 saved, balance exact to the paise, no lost update |
| **30 credits and 30 payments** racing | settles to the exact expected balance |
| **20 reversals** of the same entry at once | exactly **1** accepted (`UNIQUE reverses_entry_id`), balance back to ₹0 |
| Same idempotency key reused for a **different amount** | refused; the original entry untouched |
| `UPDATE` / `DELETE` run straight against the database | both throw — the guard is the database, not the app code |
| A fractional `1.5` paise written by raw SQL | rejected by the `STRICT` table |
| One shop reaching for **another shop's** customer | 404 on read, refused on write |

Every push runs the full suite and the typecheck on the same Node version the live server uses, plus
a second job that boots the app with **no API keys at all** and checks a spoken entry still becomes a
correct draft — so an AI provider can never quietly become a requirement instead of an upgrade.

## Run
```bash
npm install
npm test                 # all tests
npm run typecheck
npm start                # http://localhost:3000
npm run parse -- "Lakshmi akka 500 kuduthaar"   # try the voice parser
```
Environment: `PORT`, `DATABASE_PATH` (default `./khata.db`), `PUBLIC_URL` (for customer links), **`GROQ_API_KEY`** (free — turns on both server speech-to-text and smart drafts/replies; without any AI key drafts use offline rules), `ANTHROPIC_API_KEY` (optional, paid), `SARVAM_API_KEY` (optional, paid speech-to-text, see below), `CLAUDE_MODEL` (`claude-opus-5-5` default, or `claude-haiku-5-5`; compare them with `npm run compare-models`). Needs Node ≥ 22.18.

## Shopkeeper app
Open `http://localhost:3000` on a phone (Chrome on Android recommended). Tap the mic and speak in Tamil or English, or type. Check the draft card and tap **Confirm**.
- Voice input uses the browser's speech recognition (`ta-IN` / `en-IN`). Browsers only allow the microphone on **HTTPS or localhost**, so on a phone you need the deployed HTTPS site (or `adb reverse tcp:3000 tcp:3000` during development).
- Confirmed entries survive a dropped connection: they wait on the phone and are re-sent with the same idempotency key, so they can't double-save.
- Files live in `public/` (plain ES modules, no build step).

## What the shopkeeper can say
| Say (Tamil, Tanglish or English) | What happens |
|---|---|
| *Ravi anna ku 250 arisi* | Draft credit ₹250 for Ravi anna, item rice. One tap to save. |
| *Ravi anna 98765 43210 ku 250* | Same, and the mobile number picks the right Ravi when there are two. Without it the card asks "Which Ravi anna?": say or type their number (the **last 4 digits** are enough), or tap. The number is never taken as the amount. |
| *Ravi anna 200 kuduthaar* | Payment ₹200. |
| *Ravi anna arisi ku paadhi kuduthaar* | Payment of **half** the rice entry (₹500 rice → ₹250), linked to it, with the note *அரிசி ₹500-க்கு பாதி கொடுத்தார்*. Also *mukkaal* (¾), *kaal* (¼), *muzhusa* (all that's left). |
| *Ravi anna kanakku settle pannitaar* / *full ah kuduthaar* / *முழு பாக்கியும் கொடுத்தார்* / *baaki vekkaama kuduthaar* / *paid in full* | Payment of his **whole balance**, read from the ledger. The card shows and can read the bill it clears; after saving, a "fully paid ✓" receipt to hear or send. Negated forms (*full ah kudukala*, *innum baaki irukku*) are not full. "Full" for one item (*paal ku muzhusa*) pays just that item. Word list: `src/parse/settle.ts`. |
| *Ravi anna evlo tharanum?* / *Ravi paid ah?* | Answer card: what they owe and **why** — every open item, part payments, notes. 🔊 reads it aloud (or turn on "read answers aloud" in Settings). |
| *Ravi anna bill anuppu* | The bill: items since the account was last settled, payments, total to pay. **Send bill** shares it on WhatsApp with the pay link. |

More questions (the AI or the offline rules pick one from this menu; the numbers come from the ledger):

| Say | Answer |
|---|---|
| *Ravi kadaisiya eppo kuduthaaru?* | Last payment: date and amount, and what is still owed |
| *Ravi kadaisiya eppo paal vaanginaaru?* | Last purchase of that item (milk = paal = பால்) |
| *Indha maasam Ravi evlo vaanginaaru?* | Taken and paid today / yesterday / this week / this month |
| *Yaaru romba baaki?* | Who owes the most, and the shop's total dues |
| *Inniku evlo vasool?* | Money received today (or yesterday, this week, this month), with each payment |

**Every customer needs a mobile number**, and it is what tells customers apart: one number belongs to one customer in a shop, while two people may share a name ("Ravi anna 98765 43210" and "Ravi anna 91234 56789" are different people). Adding a number that's already saved picks that customer instead of making a copy. The number is also used to send the bill on WhatsApp. It is checked by our own code from what was said; it is never sent to an AI. A payment for an item ("Ravi paal ku 50 kuduthaar") is taken off that item, and the app replies *"முடிஞ்சது! பால் ₹50 முழுசா கட்டியாச்சு. ரவி அண்ணா மொத்தம் இன்னும் ₹260 தரணும்."*

Safety: the same customer + amount saved in the last 15 minutes shows a "said twice?" warning (the button becomes *Save again*). Names match across scripts (ரவி = Ravi), but the app never picks between two people with the same name on its own: it asks for the number, or you tap.

**Understanding varied speech needs an AI model.** Three choices, set in `.env`:
- **Groq — free, nothing to install, recommended:** `GROQ_API_KEY=gsk_...` from [console.groq.com](https://console.groq.com) (sign in, *API Keys*, *Create API Key*; no credit card). The same key also does the speech-to-text below, so one key turns on everything. Groq retires model ids every few months, so the app asks Groq which models are live at startup and takes the best one it knows; `GROQ_MODEL` pins one if you'd rather choose.
- **Free, on your own machine:** `OLLAMA_MODEL=gemma4:e4b` with [Ollama](https://ollama.com) running (`ollama serve`; `ollama pull gemma4:e4b` once, 6.6 GB). About 12 s per sentence on an ordinary CPU; nothing leaves the machine. `OLLAMA_URL` defaults to `http://127.0.0.1:11434`.
- **Claude** (paid, best with unusual phrasing): `ANTHROPIC_API_KEY=...`. Used instead of the other two when set.

Either way the AI only suggests; the same checks run on its output, and gaps it leaves (an amount it missed) are filled from the speech by the offline rules. With neither, the offline rules handle the common sentence shapes above.

**Smart replies.** With an AI model set up, answers to questions (*evlo tharanum?*, *bill anuppu*) are also worded by the AI, e.g. *"ரவி அண்ணா ₹310 தரணும். அரிசிக்கு ₹250 கொடுத்தாரு, பால் ₹60 இன்னும் பாக்கி."* The AI never sees or writes a number: it gets labels (`{balance}`, `{item1}`, `{pay1_amount}`…) and the account line by line, writes the sentence with labels, and `src/parse/reply.ts` fills in the ledger's values. The reply is thrown away (the fixed reply stays) if it has a digit, a number word, a currency word, an unknown label, says "only", ties a payment to the wrong item, or leaves out the balance. The fixed reply shows at once; the AI's replaces it when ready (✨). Replies are spoken when the mic was used, or always with *Read answers aloud* in Settings.

## Start by itself when the computer turns on (Linux)
`npm run autostart` installs two systemd *user* services (no admin password): **voice-khata** (the app) and, when `.env` uses `OLLAMA_MODEL`, **voice-khata-ollama** (the local AI). They start when the computer starts (even before logging in) and restart by themselves within 10 s if they crash. On start the app loads the AI model into memory, so the first question of the day isn't slow.
- Status and recent log: `npm run autostart -- status`. Live log: `journalctl --user -u voice-khata -f`.
- After changing `.env`: `systemctl --user restart voice-khata`.
- Stop or start by hand: `systemctl --user stop voice-khata` / `start`.
- Remove auto-start: `npm run autostart -- remove` (records untouched).
- If you upgrade Node (nvm), run `npm run autostart` again: the service remembers the exact Node path.
- Don't also run `npm start` while the service is running: both want port 3000.

## Use it on your phone (HTTPS, so the mic works)
Phones only allow the microphone on `https://` pages (or `localhost`), so `http://192.168.x.x:3000` opens but voice won't start. One-time setup:
1. On the computer: `npm run cert`. This makes `certs/` (git-ignored): a small **Voice Khata local CA** and a certificate for this computer's Wi-Fi address. The CA is limited by *name constraints*: it can only vouch for private network addresses (192.168.x, 10.x, 172.16–31.x, Tailscale 100.64/10), `localhost` and `*.local`, never for real websites, so installing it can't be used to spy on your other browsing.
2. `npm start`. It prints the phone address, e.g. `https://192.168.1.12:3443` (`HTTPS_PORT` changes the port).
3. On the phone, on the same Wi-Fi, open `http://<computer IP>:3000/ca.crt` and install it once:
   - **Android:** Settings → Security → Encryption & credentials → Install a certificate → **CA certificate**.
   - **iPhone:** Settings → Profile Downloaded → Install; then Settings → General → About → Certificate Trust Settings → turn on *Voice Khata local CA*.
4. Open the `https://…:3443` address on the phone. Add it to the home screen for an app icon.

If the computer's Wi-Fi address changes, run `npm run cert` again and restart. The phone keeps trusting the same CA, so there's nothing to install again. Keep `certs/ca.key` private, and don't copy it anywhere.
*Quick alternative for a single test on Android Chrome:* open `chrome://flags/#unsafely-treat-insecure-origin-as-secure`, add `http://192.168.1.12:3000`, and relaunch.
Customer bill links still point to `PUBLIC_URL`; customers' phones won't trust the local CA. Real customer links come with the online deploy (item 13).

## PIN lock
Settings → **PIN lock** sets a 4–6 digit PIN for this phone. The app then asks for it when it opens and after 1–30 minutes unused (you choose), so staff, children or customers at the counter can't add or undo entries. The PIN never leaves the phone and is stored only as a salted PBKDF2 hash. After 5 wrong tries the phone makes you wait 30 s, then longer each time. **Forgot the PIN?** Tap *Forgot?* on the lock screen: it logs out, and you log back in with the shop key (no records are lost; they live on the server). Keep the shop key written down somewhere safe.

## Backups and Excel
- **Automatic daily backup** of the whole notebook into `backups/khata-YYYY-MM-DD.db` (India date). Each copy is checked (SQLite integrity check + same number of customers and entries as the live notebook) before it replaces anything; the last 30 days are kept. Set `BACKUP_DIR` to a folder on **another disk, USB drive or a synced folder** (Google Drive / Dropbox) so a disk failure can't take both. `BACKUP_KEEP` changes how many days are kept.
- **Back up now:** `npm run backup`.
- **Restore:** stop the app (Ctrl+C), then `npm run restore -- backups/khata-2026-12-01.db`. The current notebook is kept as `khata.db.before-restore-…`, so restoring never loses anything. `npm run restore` alone lists the backups.
- **In the app, Settings → Your records:** *Backup (all records)* downloads the shop's complete records as one file; *Excel: customers & dues* and *Excel: all entries* download CSV files that open in Excel or Google Sheets (Tamil shows correctly; undone entries are marked).

## Speech-to-text

By default the browser turns speech into text. Phone browsers are weak at Tamil and Tanglish, so the server can do it instead — this is what makes voice mode reliable enough to use hands-free.

### Groq Whisper (free, recommended)

Set `GROQ_API_KEY` (see above) and that's it: the phone records 16 kHz WAV, posts it to `/api/transcribe`, and the server sends it to **Whisper large-v3** with `language=ta`. The shop's customer names go along as the prompt, which is how Whisper is told what words to expect, so "Ravi anna" is spelled the same way every time.

Free tier: 2,000 requests a day, no credit card. `GROQ_STT_MODEL` (default `whisper-large-v3`; `whisper-large-v3-turbo` is faster and slightly less accurate) and `GROQ_STT_LANG` (default `ta`) change it.

### Sarvam AI (paid)

**Sarvam AI** (`saaras:v4`) is a speech-to-text API built for Indian languages. It is used in preference to Groq when its key is set:

1. Create an account at [dashboard.sarvam.ai](https://dashboard.sarvam.ai) and copy an API key. New accounts get ₹100 free credit; after that it is about ₹0.49 per audio minute (pay as you go, excluding GST, billed per second).
2. Put the key in a `.env` file in the project folder (copy `.env.example`; `.env` is git-ignored):
   ```
   SARVAM_API_KEY=sk_...
   ```
   then run `npm start`. (Or set it inline: `SARVAM_API_KEY=sk_... npm start`.)
The app then records 16 kHz WAV in the browser (any browser, not just Chrome) and sends it to `POST /api/transcribe`, which passes it to Sarvam with `language_code=ta-IN`. The shop's customer names are sent as *key terms* so Sarvam spells them right. Audio is never stored or logged by us (it does go to Sarvam's servers). Recordings are capped at 30 s.

Options:
- `SARVAM_MODE`: `codemix` (default: Tamil words in Tamil script, English words in English, numbers as digits, e.g. "Ravi அண்ணாக்கு 250"), `transcribe` (all Tamil script), or `translit` (all Latin letters, e.g. "Ravi annaku 250").
- `SARVAM_MODEL`: default `saaras:v4`.

If Sarvam is unreachable, the key is wrong or the credit runs out, the phone falls back to the browser's recognition or typing, and the server log says why (with Sarvam's `request_id`, never the key).

### Alternative: IndicConformer on your own server
AI4Bharat's **IndicConformer** (open-source, MIT) runs locally on CPU instead (used only when `SARVAM_API_KEY` is not set):

1. The model is gated: sign in at huggingface.co, open `ai4bharat/indic-conformer-600m-multilingual` and accept its terms, then create a read token.
2. One-time setup (about 1 GB of Python packages; the model downloads on first start):
   ```
   python3 -m venv stt/.venv
   stt/.venv/bin/pip install torch torchaudio --index-url https://download.pytorch.org/whl/cpu
   stt/.venv/bin/pip install -r stt/requirements.txt
   ```
3. Run both servers:
   ```
   HF_TOKEN=hf_... stt/.venv/bin/python stt/server.py      # listens on 127.0.0.1:8765
   STT_URL=http://127.0.0.1:8765 npm start
   ```
Output is all Tamil script. `STT_DECODER=ctc` is faster, `rnnt` (default) more accurate.

## API
Shop endpoints need `Authorization: Bearer <token>` (the token is returned once at signup). Bodies are JSON; unknown fields are rejected. Errors: `{ "error": { "code", "message" } }`.

| Method | Path | What it does |
|---|---|---|
| POST | `/api/shops` | Sign up `{name, upiVpa?}` → `{shop, token}` |
| GET | `/api/shop` | Current shop |
| GET | `/api/customers` | Customers with balances, highest due first |
| POST | `/api/customers` | Add `{name, phone}` (10-digit mobile, required) → includes `shareUrl`. 400 `PHONE_REQUIRED` / `PHONE_INVALID`; 409 `PHONE_TAKEN` with `customerIds` (whose number it is) when the same name exists |
| PATCH | `/api/customers/:id` | Change `{phone}` (409 `PHONE_TAKEN` if it's someone else's) |
| POST | `/api/customers/pick` | "Which Ravi?" `{candidateIds, spoken}` (full number or last 4+ digits) → `{status: matched|uncertain|none, …}` |
| GET | `/api/customers/:id` | Customer + full history with running balance |
| GET | `/api/customers/:id/bill` | Open bill: lines since last settled, part payments, total |
| GET | `/api/customers/:id/recent` | Credits a payment could be towards + entries from the last 15 min |
| POST | `/api/transcribe` | WAV audio (16 kHz mono, ≤ 30 s) → `{transcript}` via Sarvam (or IndicConformer); 503 if neither is set up |
| POST | `/api/drafts` | `{transcript}` → `{draft}` for an entry (with `appliesTo`, `portion`, `repeatOf`), or `{answer}` (`mode: question|bill`) with each account's bill — read from the ledger, never from the AI. Saves nothing |
| POST | `/api/entries` | Confirm `{customerId, kind, amountPaise, note?, source, transcript?, idempotencyKey, appliesToEntryId?}` → 201 new / 200 duplicate |
| POST | `/api/entries/:id/reverse` | `{idempotencyKey, note?}` → reversal entry |
| GET | `/api/public/:shareToken` | Customer's page data: balance, history, `upiLink` (no login) |

## Layout
- `src/money.ts` — paise parsing/formatting
- `src/db.ts` — schema, migrations, DB-level rules
- `src/ledger.ts` — shops, customers, entries, reversals, statements
- `src/parse/` — speech → draft (number scanner, name matcher, rules + Claude extractors)
- `src/auth.ts`, `src/upi.ts`, `src/server/` — HTTP API + serves `public/`
- `public/` — shopkeeper app (`app.js`, `i18n.js` English/Tamil text, `lib.js` money helpers)
