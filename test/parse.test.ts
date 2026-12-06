import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanAmounts, ruleExtract, buildDraft, matchCustomer, draftFromSpeech, type ExtractedFields } from '../src/parse/index.ts';

const customers = [
  { id: 1, name: 'Ravi Anna' },
  { id: 2, name: 'Lakshmi Akka' },
  { id: 3, name: 'கணேஷ்' },
  { id: 4, name: 'Murugan' },
  { id: 5, name: 'Murali' },
];
const paise = (s: string) => scanAmounts(s).amounts.map((a) => a.paise);

// ---------- numbers: the only source of amounts ----------

test('digits, grouping, decimals, currency markers', () => {
  assert.deepEqual(paise('Ravi anna ku 250, arisi'), [25000]);
  assert.deepEqual(paise('₹1,25,000'), [12500000]);
  assert.deepEqual(paise('Rs.40 tea'), [4000]);
  assert.deepEqual(paise('250.50'), [25050]);
  const [a] = scanAmounts('120 ரூபாய்').amounts;
  assert.equal(a!.currencyMarked, true);
});

test('Tamil, Tanglish and English number words', () => {
  assert.deepEqual(paise('இருநூற்று ஐம்பது ரூபாய்'), [25000]);
  assert.deepEqual(paise('ரெண்டாயிரத்து ஐநூறு'), [250000]);
  assert.deepEqual(paise('2 ஆயிரத்து 500'), [250000]);
  assert.deepEqual(paise('irunootri aimbadhu'), [25000]);
  assert.deepEqual(paise('aayirathu ainooru'), [150000]);
  assert.deepEqual(paise('two hundred and fifty'), [25000]);
  assert.deepEqual(paise('1.5 lakh'), [15000000]);
});

test('ambiguous number words are flagged, never guessed', () => {
  // "two fifty" could be 250 or 52 — refuse.
  const s = scanAmounts('Ravi two fifty');
  assert.deepEqual(s.amounts, []);
  assert.equal(s.unclear[0]!.text, 'two fifty');
  assert.equal(scanAmounts('1.234').unclear.length, 1);
});

test('quantities are recognised as quantities', () => {
  const s = scanAmounts('2 kilo arisi 120');
  assert.deepEqual(s.amounts.map((a) => [a.paise, a.unitFollows]), [[200, true], [12000, false]]);
});

test('separate digit groups never merge into one number', () => {
  assert.deepEqual(paise('2 250'), [200, 25000]);
});

// ---------- rule-based extractor ----------

test('rules: the headline example', () => {
  assert.deepEqual(ruleExtract('Ravi anna ku 250, arisi'),
    { intent: 'entry', customer_name: 'Ravi anna', kind: 'credit', amount_text: '250', item: 'arisi', portion_text: null, whole_balance: false });
});

test('rules: attached dative suffix in Tamil and Tanglish', () => {
  assert.equal(ruleExtract('ரவி அண்ணாக்கு 250 அரிசி').customer_name, 'ரவி அண்ணா');
  assert.equal(ruleExtract('Murugankku 40 tea').customer_name, 'Murugan');
});

test('rules: payment detection', () => {
  const f = ruleExtract('Lakshmi akka 500 kuduthaar');
  assert.equal(f.kind, 'payment');
  assert.equal(f.customer_name, 'Lakshmi akka');
  assert.equal(f.amount_text, '500');
});

test('rules: quantity is not taken as the amount', () => {
  const f = ruleExtract('Murugan ku 2 kilo sugar 90');
  assert.equal(f.amount_text, '90');
  assert.equal(f.item, '2 kilo sugar');
});

test('rules: two bare numbers -> no amount picked', () => {
  assert.equal(ruleExtract('Murugan ku 40 60').amount_text, null);
});

// ---------- customer matching ----------

test('names: exact, honorific-insensitive, uncertain, not found', () => {
  assert.equal(matchCustomer('ravi ANNA', customers).status, 'matched');
  const lak = matchCustomer('Lakshmi', customers);
  assert.ok(lak.status === 'matched' && lak.customer.id === 2);
  const mur = matchCustomer('Muruga', customers);
  assert.equal(mur.status, 'uncertain');
  assert.equal(matchCustomer('Selvam', customers).status, 'not_found');
});

// ---------- draft validation: AI output is untrusted ----------

const fields = (f: Partial<ExtractedFields>): ExtractedFields =>
  ({ intent: 'entry', customer_name: 'Ravi Anna', kind: 'credit', amount_text: '250', item: 'arisi', portion_text: null, ...f });

test('draft: good extraction is ready for one-tap confirm', () => {
  const d = buildDraft({ transcript: 'Ravi anna ku 250, arisi', fields: fields({}), customers, extractor: 'claude' });
  assert.equal(d.amountPaise, 25000);
  assert.equal(d.customer.match?.id, 1);
  assert.deepEqual(d.issues, []);
  assert.equal(d.ready, true);
  assert.match(d.idempotencyKey, /^[0-9a-f-]{36}$/);
});

test('draft: AI inventing a number not in the speech is rejected', () => {
  const d = buildDraft({ transcript: 'Ravi anna ku 250, arisi', fields: fields({ amount_text: '2500' }), customers, extractor: 'claude' });
  assert.equal(d.amountPaise, null);
  assert.deepEqual(d.issues, ['AMOUNT_NOT_IN_SPEECH']);
  assert.equal(d.ready, false);
  assert.deepEqual(d.amountOptions, [{ paise: 25000, text: '250' }]);
});

test('draft: AI converting words to digits is rejected (must quote, not compute)', () => {
  const d = buildDraft({ transcript: 'Ravi anna ku irunootri aimbadhu', fields: fields({ amount_text: '250' }), customers, extractor: 'claude' });
  assert.equal(d.amountPaise, null);
  assert.ok(d.issues.includes('AMOUNT_NOT_IN_SPEECH'));
});

test('draft: quoting part of a number does not change its value', () => {
  // transcript says 2500; AI quotes "250" (a substring) — must not become 250 or 2500 silently
  const d = buildDraft({ transcript: 'Ravi anna ku 2500', fields: fields({ amount_text: '250' }), customers, extractor: 'claude' });
  assert.equal(d.amountPaise, null);
});

test('draft: quoted words are converted by our code', () => {
  const d = buildDraft({ transcript: 'Ravi anna ku Irunootri  Aimbadhu arisi', fields: fields({ amount_text: 'irunootri aimbadhu' }), customers, extractor: 'claude' });
  assert.equal(d.amountPaise, 25000);
});

test('draft: unclear words are flagged', () => {
  const d = buildDraft({ transcript: 'Ravi anna two fifty', fields: fields({ amount_text: 'two fifty' }), customers, extractor: 'claude' });
  assert.equal(d.amountPaise, null);
  assert.ok(d.issues.includes('AMOUNT_UNCLEAR'));
});

test('draft: several numbers -> warning but still usable', () => {
  const d = buildDraft({ transcript: 'Ravi anna ku 2 kilo arisi 120', fields: fields({ amount_text: '120' }), customers, extractor: 'claude' });
  assert.equal(d.amountPaise, 12000);
  assert.ok(d.issues.includes('MULTIPLE_AMOUNTS'));
  assert.equal(d.ready, true);
});

test('draft: unknown customer and kind disagreement', () => {
  const d = buildDraft({ transcript: 'Selvam ku 250', fields: fields({ customer_name: 'Selvam', kind: 'payment' }), customers, extractor: 'claude' });
  assert.ok(d.issues.includes('CUSTOMER_NOT_FOUND'));
  assert.ok(d.issues.includes('KIND_CHECK'));
  assert.equal(d.ready, false);
});

// ---------- end-to-end with a fake Claude client ----------

function fakeClient(result: { parsed_output: unknown; stop_reason?: string } | Error) {
  return {
    beta: { messages: { parse: async () => { if (result instanceof Error) throw result; return { stop_reason: 'end_turn', ...result }; } } },
  } as any;
}

test('draftFromSpeech uses Claude output when available', async () => {
  const client = fakeClient({ parsed_output: { intent: 'entry', customer_name: 'Ravi Anna', kind: 'credit', amount_text: '250', item: 'arisi' } });
  const d = await draftFromSpeech('ரவி அண்ணாவுக்கு... no wait, Ravi anna ku 250 arisi', customers, { client });
  assert.equal(d.extractor, 'claude');
  assert.equal(d.amountPaise, 25000);
});

test('draftFromSpeech falls back to rules when Claude fails or refuses', async () => {
  let seen: unknown;
  const d1 = await draftFromSpeech('Ravi anna ku 250, arisi', customers, { client: fakeClient(new Error('network down')), onAiError: (e) => { seen = e; }, rulesFirst: false });
  assert.equal(d1.extractor, 'rules');
  assert.equal(d1.amountPaise, 25000);
  assert.ok(seen instanceof Error);
  const d2 = await draftFromSpeech('Ravi anna ku 250', customers, { client: fakeClient({ parsed_output: null, stop_reason: 'refusal' }), rulesFirst: false });
  assert.equal(d2.extractor, 'rules');
});

test('rules first: a plain entry skips the AI; anything less than certain still asks it', async () => {
  let calls = 0;
  const client = { beta: { messages: { parse: async () => { calls++; throw new Error('AI asked'); } } } } as any;
  const fast = await draftFromSpeech('Lakshmi akka 500 kuduthaanga', customers, { client });
  assert.equal(fast.extractor, 'rules');
  assert.equal(fast.kind, 'payment');
  assert.equal(fast.amountPaise, 50000);
  assert.equal(calls, 0);
  // two numbers, a question, no amount: the AI is asked
  for (const t of ['Murugan 2 kilo sugar 90 rupees', 'Ravi anna kuduthaara', 'Ravi anna arisi']) {
    await draftFromSpeech(t, customers, { client, onAiError: () => {} });
  }
  assert.equal(calls, 3);
});

test('draftFromSpeech works fully offline with no client', async () => {
  const d = await draftFromSpeech('Lakshmi akka 500 kuduthaar', customers);
  assert.equal(d.extractor, 'rules');
  assert.equal(d.kind, 'payment');
  assert.equal(d.amountPaise, 50000);
  assert.equal(d.customer.match?.id, 2);
  assert.equal(d.ready, true);
});

test('rules: an unclear number still ends the name, and is not the amount', () => {
  const f = ruleExtract('Ravi two fifty paal');
  assert.equal(f.customer_name, 'Ravi');
  assert.equal(f.amount_text, null);
  assert.equal(f.item, 'paal');
});

test('names: a spoken prefix ("Muru") suggests Murugan, but never auto-picks', () => {
  const m = matchCustomer('Muru', customers);
  assert.equal(m.status, 'uncertain');
  assert.deepEqual(m.status === 'uncertain' && m.candidates.map((c) => c.name), ['Murugan']);
});

// ---------- questions vs entries ----------

test('questions are recognised offline in Tanglish, Tamil and English', () => {
  for (const [t, name] of [
    ['Ravi anna paid ah?', 'Ravi anna'], ['Ravi anna kuduthaara', 'Ravi anna'], ['Ravi anna evlo baaki', 'Ravi anna'],
    ['ரவி அண்ணா கொடுத்தாரா', 'ரவி அண்ணா'], ['ரவி அண்ணா பாக்கி எவ்வளவு', 'ரவி அண்ணா'],
    ['did Ravi anna pay', 'Ravi anna'], ['how much does Lakshmi akka owe', 'Lakshmi akka'],
  ] as const) {
    const f = ruleExtract(t);
    assert.equal(f.intent, 'question', t);
    assert.equal(f.customer_name, name, t);
    assert.equal(f.amount_text, null, t);
  }
  for (const t of ['Ravi anna ku 250, arisi', 'Ravi anna 200 kuduthaar', 'Ravi baaki 250']) {
    assert.equal(ruleExtract(t).intent, 'entry', t);
  }
});
