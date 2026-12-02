// Try the parser:  npm run parse -- "Ravi anna ku 250, arisi"
// Uses Claude if ANTHROPIC_API_KEY is set, otherwise the offline rules.
import Anthropic from '@anthropic-ai/sdk';
import { draftFromSpeech } from '../src/parse/index.ts';
import { formatPaise } from '../src/money.ts';

const transcript = process.argv.slice(2).join(' ') || 'Ravi anna ku 250, arisi';
const customers = [{ id: 1, name: 'Ravi Anna' }, { id: 2, name: 'Lakshmi Akka' }, { id: 3, name: 'Murugan' }];
const client = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;

const d = await draftFromSpeech(transcript, customers, { client, onAiError: (e) => console.error('AI failed, using rules:', String(e)) });
console.log(`
  heard     : ${d.transcript}
  via       : ${d.extractor}
  customer  : ${d.customer.match?.name ?? `? (said "${d.customer.spokenName ?? ''}")`}${d.customer.candidates.length ? '  maybe: ' + d.customer.candidates.map((c) => c.name).join(', ') : ''}
  type      : ${d.kind === 'credit' ? 'CREDIT (took on khata)' : 'PAYMENT (paid back)'}
  amount    : ${d.amountPaise === null ? '?' : formatPaise(d.amountPaise)}${d.amountText ? `  (from "${d.amountText}")` : ''}
  item      : ${d.item ?? '-'}
  issues    : ${d.issues.join(', ') || 'none'}
  ready     : ${d.ready ? 'yes, one tap to confirm' : 'needs a fix first'}
`);
