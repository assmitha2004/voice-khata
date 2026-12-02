// Compare Claude models (and the offline rules) on realistic shop sentences:
//   npm run compare-models
// Without ANTHROPIC_API_KEY only the offline rules run. Each model run costs a few cents.
// A case passes only if the final draft (what the shopkeeper would see) is fully right:
// entry vs question, the customer, credit vs payment, and the amount.
import Anthropic from '@anthropic-ai/sdk';
import { draftFromSpeech, MODELS, type ExtractUsage } from '../src/parse/index.ts';
import { formatPaise } from '../src/money.ts';

const customers = [
  { id: 1, name: 'Ravi Anna' }, { id: 2, name: 'Lakshmi Akka' }, { id: 3, name: 'Murugan' },
  { id: 4, name: 'Selvi' }, { id: 5, name: 'Karthik' },
];

type Expect =
  | { intent: 'entry'; customer: number; kind: 'credit' | 'payment'; paise: number }
  | { intent: 'question'; customer: number };

const CASES: Array<[string, Expect]> = [
  ['Ravi anna ku 250, arisi', { intent: 'entry', customer: 1, kind: 'credit', paise: 25000 }],
  ['Lakshmi akka 500 kuduthaanga', { intent: 'entry', customer: 2, kind: 'payment', paise: 50000 }],
  ['Murugan 2 kilo sugar 90 rupees', { intent: 'entry', customer: 3, kind: 'credit', paise: 9000 }],
  ['ரவி அண்ணாக்கு இருநூற்று ஐம்பது ரூபாய் அரிசி', { intent: 'entry', customer: 1, kind: 'credit', paise: 25000 }],
  ['Selvi GPay la 1000 anuppinanga', { intent: 'entry', customer: 4, kind: 'payment', paise: 100000 }],
  ['Karthik ku oru liter paal 60', { intent: 'entry', customer: 5, kind: 'credit', paise: 6000 }],
  ['Lakshmi akka ku aayirathu ainooru, maligai saaman', { intent: 'entry', customer: 2, kind: 'credit', paise: 150000 }],
  ['Murugan balance la 300 kattinaar', { intent: 'entry', customer: 3, kind: 'payment', paise: 30000 }],
  ['Ravi anna ku moonu packet biscuit, 30 rupees', { intent: 'entry', customer: 1, kind: 'credit', paise: 3000 }],
  ['Lakshmi akka 2000 cash la koduthanga', { intent: 'entry', customer: 2, kind: 'payment', paise: 200000 }],
  ['Murugan ku tea 15', { intent: 'entry', customer: 3, kind: 'credit', paise: 1500 }],
  ['Selvi ku 120 ரூபாய் எண்ணெய்', { intent: 'entry', customer: 4, kind: 'credit', paise: 12000 }],
  ['Ravi anna kuduthaara', { intent: 'question', customer: 1 }],
  ['Lakshmi akka evlo baaki', { intent: 'question', customer: 2 }],
  ['ரவி அண்ணா கொடுத்தாரா?', { intent: 'question', customer: 1 }],
  ['did Murugan pay back the money', { intent: 'question', customer: 3 }],
  ['Selvi kitta evvalavu vaanganum', { intent: 'question', customer: 4 }],
  ['Karthik payment pannaara', { intent: 'question', customer: 5 }],
];

// USD per million tokens (input, output), first-party API prices.
const PRICE: Record<string, [number, number]> = {
  'claude-opus-5-5': [4, 20],
  'claude-haiku-5-5': [0.1, 0.5],
};

const client = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;
const runs: Array<string | null> = [null, ...(client ? MODELS : [])];
if (!client) console.log('No ANTHROPIC_API_KEY: running the offline rules only.\n');

const summary: string[] = [];
for (const model of runs) {
  const label = model ?? 'offline rules';
  console.log(`=== ${label} ===`);
  let pass = 0, aiFailed = 0, inTok = 0, outTok = 0;
  const times: number[] = [];
  for (const [text, want] of CASES) {
    let usage: ExtractUsage | null = null;
    let failure: unknown = null;
    const d = await draftFromSpeech(text, customers, {
      client: model ? client : null,
      model: model ?? undefined,
      onAiError: (e) => { failure = e; },
      onUsage: (u) => { usage = u; },
    });
    if (failure) aiFailed++;
    if (usage) { const u = usage as ExtractUsage; inTok += u.inputTokens; outTok += u.outputTokens; times.push(u.ms); }

    const got = d.intent === 'question'
      ? { intent: 'question', customer: d.customer.match?.id ?? null }
      : { intent: 'entry', customer: d.customer.match?.id ?? null, kind: d.kind, paise: d.amountPaise };
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (ok) pass++;
    const show = (g: any) => g.intent === 'question'
      ? `question about #${g.customer ?? '?'}`
      : `${g.kind} #${g.customer ?? '?'} ${g.paise == null ? '?' : formatPaise(g.paise)}`;
    console.log(`${ok ? '  ✓' : '  ✗'} ${text}${ok ? '' : `\n      want ${show(want)}, got ${show(got)}${failure ? `  [AI failed: ${String(failure)}]` : ''}`}`);
  }
  let line = `${label.padEnd(18)} ${pass}/${CASES.length} correct`;
  if (model) {
    const [pi, po] = PRICE[model] ?? [NaN, NaN];
    const per1000 = ((inTok * pi + outTok * po) / 1e6) * (1000 / CASES.length);
    times.sort((a, b) => a - b);
    line += `   median ${times[Math.floor(times.length / 2)] ?? '?'} ms   ~$${per1000.toFixed(2)} per 1000 sentences`
      + (aiFailed ? `   (${aiFailed} AI calls failed, rules used)` : '');
  }
  summary.push(line);
  console.log();
}
console.log('=== summary ===\n' + summary.join('\n'));
