import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, newKey, rupees, type Customer } from '../lib/api';
import { useAuth } from '../lib/auth';
import { recorderMime, speak, uploadRaw } from '../lib/media';

type Question = 'balance' | 'has_paid' | 'last_payment' | 'who_owes' | 'today_summary' | 'pending_over_days';
interface Answer { question: Question; en: string; ta: string; yes?: boolean | null; customers?: { id: string; name: string; note: string | null; balancePaise: number; days?: number | null }[]; customerId?: string }
type Match = { kind: 'exact'; customer: Customer } | { kind: 'ambiguous' | 'suggest'; options: Customer[] } | { kind: 'none' };
type Result = { transcript: string; understoodBy: 'ai' | 'rules'; note: string | null; voiceMediaId?: string; sttProvider?: string } & (
  | { kind: 'entry_draft'; draft: { type: 'CREDIT' | 'PAYMENT'; amountPaise: number; items: string[]; customerName: string }; match: Match }
  | { kind: 'answer'; answer: Answer; match?: Match }
  | { kind: 'clarify'; question: Question; match: Match; en: string; ta: string }
  | { kind: 'unknown'; en: string; ta: string }
);

const MAX_SECONDS = 15;

// The phone's own speech recognition (Chrome/Edge, Android). Free, no API key.
// Typed loosely because it isn't in every TypeScript DOM lib yet.
interface PhoneRecognizer { lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number; start(): void; stop(): void; abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null }
function phoneRecognizer(): (new () => PhoneRecognizer) | null {
  const w = window as unknown as { SpeechRecognition?: new () => PhoneRecognizer; webkitSpeechRecognition?: new () => PhoneRecognizer };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}
const EXAMPLES = ['Ravi 250 rice oil', 'Lakshmi 500 kuduthaanga', 'Ravi paid pannitaana?', 'yaar yaar pay pannala', 'inniki evlo collect aachu'];

export function VoiceAssistant({ onClose, autoStart = true }: { onClose: () => void; autoStart?: boolean }) {
  const { shop } = useAuth();
  const lang = shop?.language ?? 'ta';
  const qc = useQueryClient();
  const [phase, setPhase] = useState<'idle' | 'recording' | 'thinking' | 'result'>('idle');
  const [seconds, setSeconds] = useState(0);
  const [text, setText] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const phone = useRef<PhoneRecognizer | null>(null);
  const [heard, setHeard] = useState('');
  const [fromVoice, setFromVoice] = useState(false);
  // Which language the phone should listen for. Tamil also understands Tanglish reasonably well.
  const [listenLang, setListenLang] = useState<'ta-IN' | 'en-IN'>(lang === 'en' ? 'en-IN' : 'ta-IN');
  const [serverStt, setServerStt] = useState<boolean | null>(null);
  useEffect(() => { api<{ speechToText: boolean }>('/assistant/status').then((s) => setServerStt(s.speechToText)).catch(() => setServerStt(false)); }, []);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); stopTracks(); phone.current?.abort(); window.clearInterval(timer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (autoStart) void start(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  function stopTracks() { rec.current?.stream.getTracks().forEach((t) => t.stop()); }

  /** Free path: the phone turns speech into text, our server only reads the text. */
  function startPhone(): boolean {
    const SR = phoneRecognizer();
    if (!SR) return false;
    const r = new SR();
    r.lang = listenLang;
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;
    let finalText = '';
    let failed = false;
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText += res[0].transcript; else interim += res[0].transcript;
      }
      setHeard((finalText + ' ' + interim).trim());
    };
    r.onerror = (e) => {
      failed = true;
      window.clearInterval(timer.current);
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') setError('Microphone permission is needed to speak. You can type instead.');
      else if (e.error === 'no-speech') setError('I didn’t hear anything. Tap the mic and speak again.');
      else if (e.error === 'network' && serverStt) { setError(null); void startRecording(); return; }
      else if (e.error === 'network') setError('This browser’s built-in speech-to-text isn’t available here (common in Chrome on Linux/PC). Use Chrome on your Android phone, or type below.');
      else if (e.error === 'audio-capture') setError('No microphone found. Plug one in, or type below.');
      else if (e.error === 'language-not-supported') setError('This browser can’t listen in that language. Try English, or type below.');
      else if (e.error !== 'aborted') setError(`Couldn’t listen (${e.error}). You can type instead.`);
      setPhase('idle');
    };
    r.onend = () => {
      window.clearInterval(timer.current);
      phone.current = null;
      if (failed) return;
      const text = finalText.trim();
      if (!text) { setError('I didn’t catch that. Tap the mic and speak again.'); setPhase('idle'); return; }
      setFromVoice(true);
      void sendText(text);
    };
    phone.current = r;
    setHeard('');
    setSeconds(0);
    setPhase('recording');
    timer.current = window.setInterval(() => setSeconds((s) => { if (s + 1 >= MAX_SECONDS) stop(); return s + 1; }), 1000);
    r.start();
    return true;
  }

  async function start() {
    setError(null); setResult(null); setFromVoice(false);
    if (startPhone()) return;
    await startRecording();
  }

  /** Server path: record the clip (kept as proof) and send it for speech-to-text. */
  async function startRecording() {
    if (serverStt === false) { setError('This browser can’t turn speech into text. Use Chrome, or type instead.'); setPhase('idle'); return; }
    const mime = recorderMime();
    if (!navigator.mediaDevices?.getUserMedia || !mime) { setError('This browser can’t record audio. Type instead.'); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true } });
      const r = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 24000 }); // speech needs little: ~3 KB per second
      chunks.current = [];
      r.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
      r.onstop = () => { stopTracks(); void send(new Blob(chunks.current, { type: mime })); };
      rec.current = r;
      r.start();
      setSeconds(0);
      setPhase('recording');
      timer.current = window.setInterval(() => setSeconds((s) => { if (s + 1 >= MAX_SECONDS) stop(); return s + 1; }), 1000);
    } catch {
      setError('Microphone permission is needed to speak. You can type instead.');
      setPhase('idle');
    }
  }

  function stop() {
    window.clearInterval(timer.current);
    if (phone.current) { phone.current.stop(); return; }
    if (rec.current?.state === 'recording') rec.current.stop();
  }

  async function send(blob: Blob) {
    if (blob.size < 800) { setError('That was too short. Hold on a moment and speak again.'); setPhase('idle'); return; }
    setPhase('thinking');
    try {
      show(await uploadRaw<Result>('/assistant/voice', blob));
    } catch (e) {
      const err = e as Error & { code?: string };
      setError(err.code === 'STT_NOT_CONFIGURED' ? 'Voice isn’t switched on on the server yet. Type what you would say instead.' : err.message);
      setPhase('idle');
    }
  }

  async function sendText(said = text) {
    if (!said.trim()) return;
    setError(null);
    setPhase('thinking');
    try { show(await api<Result>('/assistant/text', { method: 'POST', body: { text: said } })); }
    catch (e) { setError((e as Error).message); setPhase('idle'); }
  }

  function show(r: Result) {
    setResult(r);
    setPhase('result');
    if (r.kind === 'answer') speak(r.answer.en, r.answer.ta, lang);
    else if (r.kind === 'clarify' || r.kind === 'unknown') speak(r.en, r.ta, lang);
  }

  async function pickForQuestion(question: Question, c: Customer) {
    setPhase('thinking');
    try {
      const r = await api<{ answer: Answer }>('/assistant/answer', { method: 'POST', body: { customerId: c.id, question } });
      show({ ...(result as Result), kind: 'answer', answer: r.answer });
    } catch (e) { setError((e as Error).message); setPhase('result'); }
  }

  return (
    <div className="backdrop" onClick={() => { stop(); onClose(); }} role="presentation">
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Speak to your khata" onClick={(e) => e.stopPropagation()}>
        <h2>Speak to your khata</h2>

        {phase === 'recording' && (
          <div className="mic-wrap">
            <button className="mic live" onClick={stop} aria-label="Stop recording">■</button>
            <div className="meta num">Listening… {seconds}s · tap to stop</div>
            {heard && <p className="said" style={{ textAlign: 'center' }}>“{heard}”</p>}
          </div>
        )}
        {phase === 'thinking' && <div className="mic-wrap"><div className="spinner" aria-hidden /><div className="meta">Understanding…</div></div>}

        {phase === 'idle' && (
          <>
            <div className="mic-wrap">
              <button className="mic" onClick={start} aria-label="Start speaking">🎙</button>
              <div className="meta">Tap and say it the way you would write it</div>
              {phoneRecognizer() && (
                <div className="tabs" role="group" aria-label="Listen in" style={{ margin: 0 }}>
                  <button type="button" className="tab" aria-pressed={listenLang === 'ta-IN'} onClick={() => setListenLang('ta-IN')}>தமிழ்</button>
                  <button type="button" className="tab" aria-pressed={listenLang === 'en-IN'} onClick={() => setListenLang('en-IN')}>English</button>
                </div>
              )}
            </div>
            <form onSubmit={(e) => { e.preventDefault(); setFromVoice(false); void sendText(); }} className="type-row">
              <input aria-label="Or type it" placeholder="…or type: Ravi 250 rice oil" value={text} onChange={(e) => setText(e.target.value)} />
              <button className="btn primary" disabled={!text.trim()}>Go</button>
            </form>
            <div className="chips" style={{ marginTop: 10 }}>
              {EXAMPLES.map((x) => <button key={x} type="button" className="chip" onClick={() => setText(x)}>{x}</button>)}
            </div>
          </>
        )}

        {error && <div className="error">{error}</div>}

        {phase === 'result' && result && (
          <>
            <p className="said">“{result.transcript}”{result.understoodBy === 'rules' && <span className="meta"> · built-in reading</span>}</p>
            {result.note && <p className="hint">{result.note}</p>}
            {result.kind === 'entry_draft' && (
              <DraftCard result={result} fromVoice={fromVoice} onSaved={(msg) => { qc.invalidateQueries(); speak(msg.en, msg.ta, lang); onClose(); }} onError={setError} />
            )}
            {result.kind === 'answer' && <AnswerCard answer={result.answer} lang={lang} onDone={onClose} />}
            {result.kind === 'clarify' && (
              <>
                <div className="answer">{lang === 'ta' ? result.ta : result.en}</div>
                <CustomerChoices match={result.match} onPick={(c) => pickForQuestion(result.question, c)} />
              </>
            )}
            {result.kind === 'unknown' && <div className="answer">{lang === 'ta' ? result.ta : result.en}</div>}
            <div className="actions" style={{ marginTop: 12 }}>
              <button className="btn ghost" onClick={() => { setResult(null); setText(''); void start(); }}>🎙 Speak again</button>
              <button className="btn ghost" onClick={() => { setResult(null); setPhase('idle'); }}>⌨ Type</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function CustomerChoices({ match, onPick }: { match: Match; onPick: (c: Customer) => void }) {
  if (match.kind === 'exact' || match.kind === 'none') return null;
  return (
    <div className="card picker">
      {match.options.map((c) => (
        <button key={c.id} type="button" onClick={() => onPick(c)}>
          <span><b>{c.name}</b>{c.note ? <span className="meta"> · {c.note}</span> : null}</span>
          <span className={`num ${c.balancePaise > 0 ? 'late' : 'meta'}`}>{rupees(c.balancePaise)}</span>
        </button>
      ))}
    </div>
  );
}

function DraftCard({ result, fromVoice, onSaved, onError }: { result: Extract<Result, { kind: 'entry_draft' }>; fromVoice: boolean; onSaved: (m: { en: string; ta: string }) => void; onError: (m: string) => void }) {
  const { draft, match } = result;
  const [type, setType] = useState(draft.type);
  const [amount, setAmount] = useState(String(draft.amountPaise / 100));
  const [items, setItems] = useState(draft.items);
  const [customer, setCustomer] = useState<Customer | null>(match.kind === 'exact' ? match.customer : null);
  const [newName, setNewName] = useState(draft.customerName);
  const [busy, setBusy] = useState(false);
  const key = useRef(newKey());

  async function confirm() {
    setBusy(true);
    try {
      let c = customer;
      if (!c) c = (await api<{ customer: Customer }>('/customers', { method: 'POST', body: { name: newName.trim() } })).customer;
      const r = await api<{ balancePaise: number }>('/entries', {
        method: 'POST',
        body: { customerId: c.id, type, amount, items: type === 'CREDIT' ? items : [], source: result.voiceMediaId || fromVoice ? 'VOICE' : 'TYPED', transcript: result.transcript, voiceMediaId: result.voiceMediaId ?? null, idempotencyKey: key.current },
      });
      const amt = `₹${amount}`;
      onSaved({
        en: `Saved. ${type === 'CREDIT' ? `${amt} credit for` : `${amt} payment from`} ${c.name}. Balance ${rupees(r.balancePaise)}.`,
        ta: `சேமித்தது. ${c.name} ${type === 'CREDIT' ? `${amount} ரூபாய் கடன்` : `${amount} ரூபாய் கொடுத்தார்`}. பாக்கி ${rupees(r.balancePaise).replace('₹', '')} ரூபாய்.`,
      });
    } catch (e) {
      onError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="card draft">
      <div className="seg" role="group" aria-label="Entry type">
        <button type="button" className="CREDIT" aria-pressed={type === 'CREDIT'} onClick={() => setType('CREDIT')}>Gave on credit</button>
        <button type="button" className="PAYMENT" aria-pressed={type === 'PAYMENT'} onClick={() => setType('PAYMENT')}>Got payment</button>
      </div>
      {customer ? (
        <div className="draft-row"><span className="meta">Customer</span><b>{customer.name}{customer.note ? <span className="meta"> · {customer.note}</span> : null}</b>
          {match.kind !== 'exact' && <button className="link-btn" onClick={() => setCustomer(null)}>change</button>}</div>
      ) : (
        <>
          {match.kind !== 'none' && match.kind !== 'exact' && (
            <><div className="hint" style={{ margin: '0 0 6px' }}>{match.kind === 'ambiguous' ? `Which ${draft.customerName}?` : `Did you mean…`}</div><CustomerChoices match={match} onPick={setCustomer} /></>
          )}
          <label className="field"><span>{match.kind === 'ambiguous' ? 'Or add as a new customer' : 'New customer'}</span><input value={newName} onChange={(e) => setNewName(e.target.value)} /></label>
        </>
      )}
      <label className="field"><span>Amount (₹)</span><input className="amount-input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} /></label>
      {type === 'CREDIT' && items.length > 0 && (
        <div className="chips">{items.map((it) => <span className="chip" key={it}>{it}<button type="button" aria-label={`Remove ${it}`} onClick={() => setItems(items.filter((x) => x !== it))}>×</button></span>)}</div>
      )}
      <button className={`btn lg block ${type === 'CREDIT' ? 'owe' : 'paid'}`} disabled={busy || !amount || (!customer && (!newName.trim() || match.kind === 'ambiguous' && !newName.trim()))} onClick={confirm}>
        {busy ? 'Saving…' : `✓ Save ${type === 'CREDIT' ? 'credit' : 'payment'} ₹${amount}${!customer ? ` · add ${newName.trim()}` : ''}`}
      </button>
    </div>
  );
}

function AnswerCard({ answer, lang, onDone }: { answer: Answer; lang: 'ta' | 'en'; onDone: () => void }) {
  return (
    <>
      <div className={`answer ${answer.yes === true ? 'yes' : answer.yes === false ? 'no' : ''}`}>
        {answer.yes === true ? '✅ ' : answer.yes === false ? '❌ ' : ''}{lang === 'ta' ? answer.ta : answer.en}
        {lang === 'ta' && <div className="meta" style={{ marginTop: 6 }}>{answer.en}</div>}
      </div>
      {answer.customerId && <Link className="btn ghost block" to={`/customers/${answer.customerId}`} onClick={onDone}>Open khata</Link>}
      {!!answer.customers?.length && (
        <div className="card"><ul className="list">
          {answer.customers.slice(0, 20).map((c) => (
            <li key={c.id}><Link className="row-link" to={`/customers/${c.id}`} onClick={onDone}>
              <span className="grow"><div className="name">{c.name}</div>{c.days != null && <div className="meta">pending {c.days} days</div>}</span>
              <span className="amt num owe">{rupees(c.balancePaise)}</span>
            </Link></li>
          ))}
        </ul></div>
      )}
      <button className="link-btn" style={{ marginTop: 8 }} onClick={() => speak(answer.en, answer.ta, lang)}>🔊 Say it again</button>
    </>
  );
}
