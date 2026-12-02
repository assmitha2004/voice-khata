// "Paid everything" in all the ways it is said — and the near-misses that must NOT count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findWholeBalance } from '../src/parse/settle.ts';

const FULL = [
  // Tanglish: full / motham / ellam / muzhusa / poora
  'Ravi anna full ah kuduthaar', 'Ravi anna fulla kuduthaaru', 'Ravi anna full amount kuduthaar', 'Ravi full payment pannitaar',
  'Ravi anna motham kuduthaar', 'Ravi anna mothama kuduthutaaru', 'Ravi mothamaa kattitaar', 'Ravi motha baaki kuduthaar', 'Ravi anna mottham kuduthaanga',
  'Ravi anna ellam kuduthaar', 'Ravi ellaam kuduthutaar', 'Ravi ellathaiyum kuduthaar', 'Lakshmi akka ellame kattitaanga',
  'Ravi muzhusa kuduthaar', 'Ravi anna muzhu baaki kuduthaar', 'Ravi mulusa kattinaar', 'Ravi muzhuvadhum kuduthaar', 'Ravi muzhusaa kuduthuttaaru',
  'Ravi poora kuduthaar', 'Ravi pooravum kattitaanga',
  // baaki / kanakku / kadan
  'Ravi baaki ellam kuduthaar', 'Ravi anna baaki illama kuduthaar', 'Ravi baaki vekkama kuduthaar', 'Ravi anna kuduthaar baaki illa',
  'Ravi anna kanakku settle pannitaar', 'Ravi settle pannitaar', 'Ravi anna kanakku clear pannitaar', 'Ravi clear pannitaanga',
  'Ravi anna kanakku mudichitaar', 'Ravi anna kanakku mudinjidhu', 'Ravi kanakku mudinjathu', 'Ravi anna kanakku theerthutaar',
  'Ravi kadan adaichitaar', 'Ravi anna kadan theerthaar', 'Ravi account close pannitaar', 'Ravi anna kanakku close', 'Ravi baaki zero',
  // Tamil script
  'ரவி அண்ணா முழுசா கொடுத்தார்', 'ரவி அண்ணா முழு பாக்கியும் கொடுத்தார்', 'ரவி முழுவதும் கட்டினார்', 'ரவி அண்ணா மொத்தமா கொடுத்தார்',
  'ரவி மொத்த பாக்கி கொடுத்தார்', 'ரவி அண்ணா எல்லாம் கொடுத்தார்', 'லட்சுமி அக்கா எல்லாத்தையும் கட்டிட்டாங்க', 'ரவி பாக்கி இல்லாம கொடுத்தார்',
  'ரவி பாக்கி வைக்காம கொடுத்தார்', 'ரவி அண்ணா கணக்கை செட்டில் பண்ணிட்டார்', 'ரவி அண்ணா கணக்கு முடிஞ்சது', 'ரவி கணக்கை முடிச்சிட்டார்',
  'ரவி அண்ணா கடனை அடைச்சிட்டார்', 'ரவி கடன் தீர்த்துட்டார்', 'ரவி அண்ணா கணக்கு தீர்ந்தது', 'ரவி ஃபுல்லா கொடுத்தார்',
  'ரவி க்ளியர் பண்ணிட்டார்', 'ரவி பூரா கொடுத்தார்', 'ரவி அண்ணா கொடுத்தார் பாக்கி இல்லை', 'ரவி அனைத்தையும் செலுத்தினார்',
  // English
  'Ravi paid everything', 'Ravi paid in full', 'Ravi paid off', 'Ravi cleared his dues', 'Ravi settled his account', 'Ravi paid the whole balance',
  'Ravi paid all', 'Ravi cleared everything', 'Ravi paid full', 'Ravi anna paid the full amount',
];

const NOT_FULL = [
  // part payments and plain entries
  'Ravi anna 200 kuduthaar', 'Ravi anna arisi ku paadhi kuduthaar', 'Ravi anna ku 250 arisi', 'Ravi anna ku ellam saaman 500',
  // negatives: didn't pay fully / still owes
  'Ravi anna full ah kudukala', 'Ravi muzhusa kudukkala, 200 kuduthaar', 'Ravi innum baaki irukku', 'Ravi anna mothama kattala',
  'ரவி முழுசா கொடுக்கல', 'ரவி இன்னும் பாக்கி இருக்கு', 'Ravi did not pay everything', 'Ravi paid only half', 'Ravi konjam kuduthaar',
  // other "finished" things: milk ran out is not an account
  'paal mudinjidhu', 'Ravi anna ku 2 kilo sugar, stock over',
  // just the name and a balance question
  'Ravi anna evlo baaki', 'Ravi anna kanakku anuppu',
];

test('every way of saying "paid in full" is recognised', () => {
  const missed = FULL.filter((t) => !findWholeBalance(t));
  assert.deepEqual(missed, []);
});

test('part payments, negatives and other "finished" things are not a full settlement', () => {
  const wrong = NOT_FULL.filter((t) => findWholeBalance(t));
  assert.deepEqual(wrong, []);
});

test('the matched words are shown as spoken', () => {
  assert.equal(findWholeBalance('Ravi anna kanakku settle pannitaar')?.text, 'kanakku settle');
  assert.equal(findWholeBalance('ரவி பாக்கி இல்லாம கொடுத்தார்')?.text, 'பாக்கி இல்லாம');
});

// ---------- through the parser and the server ----------
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/server/app.ts';
import { ruleExtract } from '../src/parse/index.ts';

test('offline rules: name, payment and no item for settle sentences', () => {
  for (const t of ['Ravi anna kanakku settle pannitaar', 'Ravi anna full ah kuduthaar', 'ரவி அண்ணா கணக்கை முடிச்சிட்டார்', 'Ravi anna baaki illama kuduthaar']) {
    const x = ruleExtract(t);
    assert.equal(x.intent, 'entry', t);
    assert.equal(x.kind, 'payment', t);
    assert.match(x.customer_name ?? '', /^(Ravi anna|ரவி அண்ணா)$/, t);
    assert.equal(x.item, null, t);
    assert.equal(x.whole_balance, true, t);
  }
  assert.equal(ruleExtract('Ravi anna full ah kuduthaara?').intent, 'question');
});

test('API: "paid everything" = the whole balance from the ledger, with the bill it clears', async () => {
  const handler = createApp({ db: openDb(':memory:'), log: () => {} });
  const server = createServer((q, s) => void handler(q, s));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const B = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let tok = '';
  let n = 0;
  const call = async (method: string, path: string, body?: unknown) =>
    (await (await fetch(B + path, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })).json()) as any;
  const draft = async (t: string) => (await call('POST', '/api/drafts', { transcript: t })).draft;
  try {
    tok = (await call('POST', '/api/shops', { name: 'K' })).token;
    const ravi = (await call('POST', '/api/customers', { name: 'Ravi anna', address: '1, Test street', phone: '9876543210' })).customer;
    const save = (kind: string, amountPaise: number, note: string) =>
      call('POST', '/api/entries', { customerId: ravi.id, kind, amountPaise, note, source: 'manual', idempotencyKey: `settle-test-${++n}` });
    let d = await draft('Ravi anna full ah kuduthaar');
    assert.ok(d.issues.includes('NOTHING_DUE'), 'nothing owed yet');
    await save('credit', 50000, 'arisi');
    await save('credit', 6000, 'paal');

    for (const t of ['Ravi anna kanakku settle pannitaar', 'ரவி அண்ணா முழுசா கொடுத்தார்', 'Ravi anna muzhusa kuduthaar', 'Ravi paid everything']) {
      d = await draft(t);
      assert.equal(d.kind, 'payment', t);
      assert.equal(d.amountPaise, 56000, t);
      assert.equal(d.ready, true, t);
      assert.ok(d.wholeBalance, t);
      assert.deepEqual(d.bill.lines.map((l: any) => l.amountPaise), [50000, 6000], t);
    }
    // "full" for one named item: just what's left on the milk
    d = await draft('Ravi anna paal ku muzhusa kuduthaar');
    assert.equal(d.amountPaise, 6000);
    assert.equal(d.appliesTo.note, 'paal');
    assert.equal(d.wholeBalance, null);
    // said "full" with a different amount -> warned
    d = await draft('Ravi anna 500 full ah kuduthaar');
    assert.equal(d.amountPaise, 50000);
    assert.ok(d.issues.includes('NOT_FULL_BALANCE'));
    // negated -> a normal part payment
    d = await draft('Ravi anna full ah kudukala, 200 kuduthaar');
    assert.equal(d.amountPaise, 20000);
    assert.equal(d.wholeBalance, null);
    // after paying it all, the bill is empty and the balance is 0
    await call('POST', '/api/entries', { customerId: ravi.id, kind: 'payment', amountPaise: 56000, note: 'kanakku settle', source: 'voice', idempotencyKey: 'settle-test-final' });
    const bill = (await call('GET', `/api/customers/${ravi.id}/bill`)).bill;
    assert.equal(bill.balancePaise, 0);
    assert.equal(bill.lines.length, 0);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('"oru paisa kooda baaki vekkaama" is a full settlement, not a ₹1 payment', async () => {
  const { buildDraft } = await import('../src/parse/index.ts');
  const { applyLedgerContext } = await import('../src/parse/draft.ts');
  for (const t of ['Ravi anna oru paisa baaki vekkaama kuduthutaaru', 'Ravi oru paisa kooda baaki vaikkaama kuduthaar', 'ரவி ஒரு பைசா கூட பாக்கி வைக்காம கொடுத்தார்']) {
    assert.ok(findWholeBalance(t), t);
    const d = buildDraft({ transcript: t, fields: ruleExtract(t), customers: [{ id: 1, name: 'Ravi anna' }, { id: 2, name: 'Ravi' }].slice(t.includes('anna') || t.includes('அண்ணா') ? 0 : 1, t.includes('anna') || t.includes('அண்ணா') ? 1 : 2), extractor: 'rules' });
    assert.equal(d.amountPaise, null, t);
    const full = applyLedgerContext(d, { credits: [], balancePaise: 56000 });
    assert.equal(full.amountPaise, 56000, t);
  }
});

test('a payment is not linked to an item that was never said', async () => {
  const { buildDraft } = await import('../src/parse/index.ts');
  const { applyLedgerContext } = await import('../src/parse/draft.ts');
  const t = 'Ravi anna full ah kudukala, 200 dhaan kuduthaar';
  const d = buildDraft({ transcript: t, fields: { ...ruleExtract(t), item: null, portion_text: 'full' }, customers: [{ id: 1, name: 'Ravi anna' }], extractor: 'local' });
  const out = applyLedgerContext(d, { credits: [{ id: 9, amountPaise: 6000, note: 'paal', createdAt: '2026-12-01T00:00:00Z', remainingPaise: 6000 }], balancePaise: 56000 });
  assert.equal(out.amountPaise, 20000);
  assert.equal(out.appliesTo, null);
  assert.equal(out.wholeBalance, null);
});
