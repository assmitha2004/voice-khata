// Same names told apart by address, cross-script names, "paid half of the rice", repeats, and bills.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb, migrate, MIGRATIONS } from '../src/db.ts';
import {
  createShop, addCustomer, recordEntry, reverseEntry, getBill, getCredits, findRecentSame, updateCustomer,
} from '../src/ledger.ts';
import { phoneticKey, compareAddresses } from '../src/parse/phonetic.ts';
import { matchCustomer, ruleExtract, buildDraft, applyLedgerContext, type ExtractedFields } from '../src/parse/index.ts';
import { resolveCustomer, portionPaise } from '../src/parse/draft.ts';
import { pickByAddress } from '../src/parse/pick.ts';
import { createApp } from '../src/server/app.ts';

let n = 0;
const key = () => `test-key-${++n}-xxxxxxxx`;

// ---------- names and addresses ----------

test('names sound the same across Tamil and English script', () => {
  for (const [a, b] of [['Ravi', 'ரவி'], ['Murugan', 'முருகன்'], ['Karthik', 'கார்த்திக்'], ['Lakshmi', 'லட்சுமி'], ['Senthil', 'செந்தில்']]) {
    assert.equal(phoneticKey(a!), phoneticKey(b!), `${a} ~ ${b}`);
  }
  assert.notEqual(phoneticKey('Murugan'), phoneticKey('Murali'));
});

test('addresses: same place said differently, different streets kept apart', () => {
  assert.equal(compareAddresses('Gandhi street', 'காந்தி தெரு'), 'same');
  assert.equal(compareAddresses('gandhi st', 'near Gandhi Street'), 'same');
  assert.equal(compareAddresses('காந்தி தெருவில்', 'gandhi theru'), 'same');
  assert.equal(compareAddresses('market road', 'மார்க்கெட் ரோடு'), 'same');
  assert.equal(compareAddresses('Gandhi street', 'Gandhi road'), 'maybe');
  assert.equal(compareAddresses('Gandhi street', 'Nehru street'), 'different');
  assert.equal(compareAddresses('Anna nagar', 'KK nagar'), 'different');
});

const twoRavis = [
  { id: 1, name: 'Ravi anna', address: 'Gandhi street' },
  { id: 2, name: 'ரவி அண்ணா', address: 'மார்க்கெட் ரோடு' },
  { id: 3, name: 'Murugan', address: null },
];

test('same name: no address -> ask; address said (any script) -> that one', () => {
  const none = matchCustomer('Ravi anna', twoRavis);
  assert.ok(none.status === 'uncertain' && none.reason === 'same_name');
  assert.deepEqual(none.status === 'uncertain' && none.candidates.map((c) => c.id), [1, 2]);
  for (const addr of ['Gandhi street', 'காந்தி தெரு', 'gandhi st']) {
    const m = matchCustomer('ரவி', twoRavis, addr);
    assert.ok(m.status === 'matched' && m.customer.id === 1, addr);
  }
  const m2 = matchCustomer('Ravi', twoRavis, 'market rd');
  assert.ok(m2.status === 'matched' && m2.customer.id === 2);
  const other = matchCustomer('Ravi anna', twoRavis, 'Nehru street');
  assert.ok(other.status === 'uncertain' && other.reason === 'same_name');
  // Only one Murugan, no address saved, but the speaker named a place: ask, don't guess.
  const mu = matchCustomer('Murugan', twoRavis, 'Gandhi street');
  assert.ok(mu.status === 'uncertain' && mu.reason === 'address_differs');
  assert.equal(matchCustomer('Murugan', twoRavis).status, 'matched');
});

const f = (x: Partial<ExtractedFields>): ExtractedFields => ({
  intent: 'entry', customer_name: 'Ravi anna', customer_address: null, kind: 'credit', amount_text: '250', item: null, portion_text: null, ...x,
});

test("the AI's customer pick is checked: siblings need an address, invented addresses don't count", () => {
  // AI sure it's #1, but there are two Ravis and no address was said -> ask.
  let d = buildDraft({ transcript: 'Ravi anna ku 250', fields: f({ customer_id: 1 }), customers: twoRavis, extractor: 'claude' });
  assert.ok(d.issues.includes('ADDRESS_NEEDED'));
  assert.equal(d.ready, false);
  // AI claims an address that isn't in the speech -> ignored.
  d = buildDraft({ transcript: 'Ravi anna ku 250', fields: f({ customer_id: 1, customer_address: 'Gandhi street' }), customers: twoRavis, extractor: 'claude' });
  assert.ok(d.issues.includes('ADDRESS_NEEDED'));
  // Really said -> accepted.
  d = buildDraft({ transcript: 'Gandhi street Ravi anna ku 250', fields: f({ customer_id: 1, customer_address: 'Gandhi street' }), customers: twoRavis, extractor: 'claude' });
  assert.equal(d.customer.match?.id, 1);
  assert.equal(d.ready, true);
  // AI picks #2 but the said address is plainly #1's street -> not trusted.
  const r = resolveCustomer(f({ customer_id: 2, customer_address: 'Gandhi street' }), twoRavis);
  assert.equal(r.status, 'uncertain');
  // AI picks an id that doesn't exist -> offline matching decides.
  assert.equal(resolveCustomer(f({ customer_id: 99 }), twoRavis).status, 'uncertain');
});

test('rules (offline): address, bill and "paid half" sentences', () => {
  let x = ruleExtract('Gandhi street Ravi anna ku 250 arisi');
  assert.deepEqual([x.customer_name, x.customer_address, x.amount_text, x.item], ['Ravi anna', 'Gandhi street', '250', 'arisi']);
  x = ruleExtract('Ravi anna Anna nagar 300 paal');
  assert.deepEqual([x.customer_name, x.customer_address], ['Ravi anna', 'Anna nagar']);
  x = ruleExtract('Ravi anna arisi ku paadhi kuduthaar');
  assert.deepEqual([x.intent, x.kind, x.customer_name, x.item, x.portion_text, x.amount_text], ['entry', 'payment', 'Ravi anna', 'arisi', 'paadhi', null]);
  for (const t of ['Ravi anna bill anuppu', 'send Lakshmi akka bill', 'ரவி அண்ணா கணக்கு அனுப்பு', 'Gandhi street Ravi anna bill']) {
    assert.equal(ruleExtract(t).intent, 'bill', t);
  }
  assert.equal(ruleExtract('Gandhi street Ravi anna bill').customer_address, 'Gandhi street');
  assert.equal(ruleExtract('Ravi anna bill').customer_name, 'Ravi anna');
});

test('"paid half of the rice": our code computes the amount from the saved entry', () => {
  assert.equal(portionPaise(50000, 1, 2), 25000);
  assert.equal(portionPaise(25001, 1, 2), 12501); // half a paisa rounds up
  assert.equal(portionPaise(9999, 3, 4), 7499);
  const credits = [
    { id: 11, amountPaise: 6000, note: 'paal', createdAt: '2026-12-02T10:00:00Z', remainingPaise: 6000 },
    { id: 10, amountPaise: 50000, note: 'arisi 5 kg', createdAt: '2026-12-01T10:00:00Z', remainingPaise: 50000 },
  ];
  const base = buildDraft({ transcript: 'Ravi anna arisi ku paadhi kuduthaar', fields: f({ kind: 'payment', amount_text: null, item: 'arisi', portion_text: 'paadhi' }), customers: twoRavis.slice(0, 1), extractor: 'claude' });
  assert.ok(base.issues.includes('AMOUNT_MISSING'));
  const d = applyLedgerContext(base, { credits });
  assert.equal(d.appliesTo?.id, 10);
  assert.equal(d.amountPaise, 25000);
  assert.equal(d.ready, true);
  // AI quoting a fraction that wasn't said is ignored.
  const fake = buildDraft({ transcript: 'Ravi anna arisi ku kuduthaar', fields: f({ kind: 'payment', amount_text: null, item: 'arisi', portion_text: 'paadhi' }), customers: twoRavis.slice(0, 1), extractor: 'claude' });
  assert.equal(fake.portion, null);
  // "fully" pays what is left.
  const full = applyLedgerContext(buildDraft({ transcript: 'Ravi anna paal muzhusa kuduthaar', fields: f({ kind: 'payment', amount_text: null, item: 'paal', portion_text: 'muzhusa' }), customers: twoRavis.slice(0, 1), extractor: 'claude' }),
    { credits: [{ ...credits[0]!, remainingPaise: 2000 }, credits[1]!] });
  assert.equal(full.amountPaise, 2000);
});

test('same entry said again within minutes -> warning (never blocked)', () => {
  const d = applyLedgerContext(buildDraft({ transcript: 'Ravi anna ku 250', fields: f({}), customers: twoRavis.slice(0, 1), extractor: 'rules' }), {
    credits: [], recentSame: () => ({ id: 5, createdAt: '2026-12-02T10:00:00Z', note: null }),
  });
  assert.ok(d.issues.includes('POSSIBLE_REPEAT'));
  assert.equal(d.ready, true);
});

// ---------- ledger: bills ----------

test('bill: open items since last settled, part payments explained, undone entries left out', () => {
  const db = openDb(':memory:');
  const shop = createShop(db, { name: 'S' });
  const c = addCustomer(db, shop.id, { name: 'Ravi anna', address: 'Gandhi street' });
  const e = (kind: 'credit' | 'payment', paise: number, note: string | null = null, appliesToEntryId: number | null = null) =>
    recordEntry(db, { shopId: shop.id, customerId: c.id, kind, amountPaise: paise, note, source: 'voice', idempotencyKey: key(), appliesToEntryId }).entry;
  e('credit', 10000, 'old');
  e('payment', 10000);                       // settled: the bill starts after this
  const rice = e('credit', 50000, 'arisi');
  const milk = e('credit', 6000, 'paal');
  const wrong = e('credit', 99900, 'mistake');
  reverseEntry(db, { shopId: shop.id, entryId: wrong.id, idempotencyKey: key() });
  e('payment', 25000, 'அரிசி ₹500-க்கு பாதி கொடுத்தார்', rice.id);
  const bill = getBill(db, shop.id, c.id);
  assert.deepEqual(bill.lines.map((l) => [l.kind, l.amount_paise]), [['credit', 50000], ['credit', 6000], ['payment', 25000]]);
  assert.equal(bill.balance_paise, 31000);
  assert.equal(bill.taken_paise, 56000);
  assert.equal(bill.paid_paise, 25000);
  assert.equal(bill.lines[0]!.paid_towards_paise, 25000);
  assert.equal(bill.lines[2]!.applies_to?.note, 'arisi');
  const credits = getCredits(db, shop.id, c.id);
  assert.deepEqual(credits.map((x) => [x.id, x.remaining_paise]), [[milk.id, 6000], [rice.id, 25000], [1, 10000]]);
  assert.ok(findRecentSame(db, shop.id, c.id, 'credit', 6000));
  assert.equal(findRecentSame(db, shop.id, c.id, 'credit', 99900), undefined, 'undone entries are not repeats');
  // A payment can only point at a credit of the same customer.
  const other = addCustomer(db, shop.id, { name: 'Murugan' });
  assert.throws(() => recordEntry(db, { shopId: shop.id, customerId: other.id, kind: 'payment', amountPaise: 100, source: 'manual', idempotencyKey: key(), appliesToEntryId: rice.id }), /not a credit of this customer/);
  assert.throws(() => recordEntry(db, { shopId: shop.id, customerId: c.id, kind: 'credit', amountPaise: 100, source: 'manual', idempotencyKey: key(), appliesToEntryId: rice.id }), /only a payment/);
});

test('upgrading an existing database keeps every customer and entry', () => {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  for (const m of MIGRATIONS.slice(0, 2)) raw.exec(m);
  raw.exec('PRAGMA user_version = 2');
  raw.exec(`INSERT INTO shops (id, name) VALUES (1, 'S');
    INSERT INTO customers (id, shop_id, name, name_key, share_token) VALUES (7, 1, 'Ravi', 'ravi', 'tok_aaaaaaaaaaaaaaaaaaaa');
    INSERT INTO entries (shop_id, customer_id, kind, amount_paise, source, idempotency_key) VALUES (1, 7, 'credit', 500, 'voice', 'k-0000001');`);
  migrate(raw);
  assert.equal((raw.prepare('PRAGMA user_version').get() as any).user_version, MIGRATIONS.length);
  assert.equal((raw.prepare('SELECT name, address, share_token FROM customers WHERE id = 7').get() as any).share_token, 'tok_aaaaaaaaaaaaaaaaaaaa');
  assert.equal((raw.prepare('SELECT count(*) AS n FROM entries').get() as any).n, 1);
  assert.equal((raw.prepare('PRAGMA foreign_keys').get() as any).foreign_keys, 1);
  assert.throws(() => raw.exec('DELETE FROM customers'), /cannot be deleted/);
  assert.throws(() => raw.exec(`INSERT INTO entries (shop_id, customer_id, kind, amount_paise, source, idempotency_key) VALUES (2, 7, 'credit', 5, 'voice', 'k-0000002')`), /does not belong|FOREIGN KEY/);
  const db = raw as any;
  updateCustomer(db, 1, 7, { address: 'Gandhi street' });
  assert.equal(addCustomer(db, 1, { name: 'Ravi', address: 'Market road' }).name, 'Ravi');
});

// ---------- the whole flow through the API (offline rules, no AI key) ----------

test('API: two Ravis, ask by address, repeat warning, paid half, bill', async () => {
  const handler = createApp({ db: openDb(':memory:'), log: () => {} });
  const server = createServer((q, s) => void handler(q, s));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const B = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let tok = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(B + path, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, json: (await r.json()) as any };
  };
  try {
    tok = (await call('POST', '/api/shops', { name: 'Kadai' })).json.token;
    const r1 = (await call('POST', '/api/customers', { name: 'Ravi anna', address: '12, Gandhi street', phone: '9876543210' })).json.customer;
    const r2 = (await call('POST', '/api/customers', { name: 'ரவி அண்ணா', address: '5, மார்க்கெட் ரோடு', phone: '9876543210' })).json.customer;
    const dup = await call('POST', '/api/customers', { name: 'ravi', address: '12 gandhi st', phone: '9876543210' });
    assert.equal(dup.status, 409);
    assert.deepEqual(dup.json.error.customerIds, [r1.id]);

    // No address: the app must ask which Ravi.
    let d = (await call('POST', '/api/drafts', { transcript: 'Ravi anna ku 500 arisi' })).json.draft;
    assert.ok(d.issues.includes('ADDRESS_NEEDED'));
    assert.deepEqual(d.customer.candidates.map((c: any) => c.id).sort(), [r1.id, r2.id].sort());
    const pick = (await call('POST', '/api/customers/pick', { candidateIds: [r1.id, r2.id], address: 'காந்தி தெரு' })).json;
    assert.equal(pick.status, 'matched');
    assert.equal(pick.customer.id, r1.id);

    const save = (body: object) => call('POST', '/api/entries', { source: 'voice', idempotencyKey: key(), ...body });
    const rice = (await save({ customerId: r1.id, kind: 'credit', amountPaise: 50000, note: 'arisi' })).json.entry;

    // Same thing said again: warned.
    d = (await call('POST', '/api/drafts', { transcript: 'Gandhi street Ravi anna ku 500 arisi' })).json.draft;
    assert.equal(d.customer.match.id, r1.id);
    assert.ok(d.issues.includes('POSSIBLE_REPEAT'));
    assert.equal(d.repeatOf.id, rice.id);

    // "Paid half for the rice"
    d = (await call('POST', '/api/drafts', { transcript: 'Gandhi street Ravi anna arisi ku paadhi kuduthaar' })).json.draft;
    assert.equal(d.kind, 'payment');
    assert.equal(d.appliesTo.id, rice.id);
    assert.equal(d.amountPaise, 25000);
    assert.equal(d.ready, true);
    const paid = await save({ customerId: r1.id, kind: 'payment', amountPaise: 25000, note: 'அரிசி ₹500-க்கு பாதி கொடுத்தார்', appliesToEntryId: rice.id });
    assert.equal(paid.status, 201);
    assert.equal(paid.json.entry.appliesToEntryId, rice.id);

    // Bill by voice: lines + total, all from the ledger.
    const a = (await call('POST', '/api/drafts', { transcript: 'Gandhi street Ravi anna bill anuppu' })).json.answer;
    assert.equal(a.mode, 'bill');
    assert.equal(a.status, 'matched');
    const bill = a.accounts[0].bill;
    assert.equal(bill.balancePaise, 25000);
    assert.deepEqual(bill.lines.map((l: any) => l.amountPaise), [50000, 25000]);
    assert.equal(bill.lines[1].appliesTo.note, 'arisi');
    assert.ok(a.accounts[0].customer.shareUrl.includes('/c/'));

    const recent = (await call('GET', `/api/customers/${r1.id}/recent`)).json;
    assert.equal(recent.credits[0].remainingPaise, 25000);
    assert.equal((await call('GET', `/api/customers/${r1.id}/bill`)).json.bill.balancePaise, 25000);
    assert.equal((await call('PATCH', `/api/customers/${r2.id}`, { address: '12 Gandhi st' })).status, 409);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('pick by address: offline when clear, "none" when nobody lives there', async () => {
  assert.equal((await pickByAddress('market rd', twoRavis.slice(0, 2))).status, 'matched');
  assert.equal((await pickByAddress('Nehru street', twoRavis.slice(0, 2))).status, 'none');
});

test('"how much should Ravi give" is a question; with an amount it stays an entry', () => {
  for (const t of ['Gandhi street Ravi anna evlo tharanum', 'Ravi anna tharanum', 'ரவி அண்ணா எவ்வளவு தரணும்']) {
    const x = ruleExtract(t);
    assert.equal(x.intent, 'question', t);
    assert.match(x.customer_name ?? '', /^(Ravi anna|ரவி அண்ணா)$/, t);
  }
  assert.equal(ruleExtract('Gandhi street Ravi anna evlo tharanum').customer_address, 'Gandhi street');
  assert.equal(ruleExtract('Ravi anna 250 tharanum').intent, 'entry');
});

test('a model that translates instead of copying: same place / same fraction accepted, invented ones not', () => {
  const tr = 'காந்தி தெரு ரவி அண்ணா அரிசிக்கு பாதி கொடுத்தார்';
  const d = buildDraft({ transcript: tr, fields: f({ kind: 'payment', amount_text: null, item: 'arisi', customer_id: 1, customer_address: 'Gandhi Street', portion_text: 'paadhi' }), customers: twoRavis, extractor: 'local' });
  assert.equal(d.customer.match?.id, 1);
  assert.deepEqual(d.portion, { text: 'பாதி', num: 1, den: 2 });
  // A different street, or a fraction that wasn't said, are still rejected.
  const d2 = buildDraft({ transcript: tr, fields: f({ kind: 'payment', amount_text: null, customer_id: 1, customer_address: 'Nehru Street', portion_text: 'mukkaal' }), customers: twoRavis, extractor: 'local' });
  assert.ok(d2.issues.includes('ADDRESS_NEEDED'));
  assert.equal(d2.portion, null);
});

test('AI leaves the amount out: our own number reader fills it from the speech', async () => {
  const { draftFromSpeech } = await import('../src/parse/index.ts');
  const client = { beta: { messages: { parse: async () => ({ stop_reason: 'end_turn', parsed_output: {
    intent: 'entry', customer_name: 'Murugan', customer_address: null, customer_id: 3, candidate_ids: [], kind: 'credit', amount_text: null, item: '40 tea', portion_text: null,
  } }) } } } as any;
  const d = await draftFromSpeech('Murugan ku 40 tea', twoRavis, { client });
  assert.equal(d.amountPaise, 4000);
  assert.equal(d.item, 'tea');
  assert.equal(d.extractor, 'claude');
});
