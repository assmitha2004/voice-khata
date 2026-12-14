// Speech-to-text providers behind /api/transcribe. Audio is passed through and never stored or logged.
//   sarvamTranscriber: Sarvam AI cloud API (default when SARVAM_API_KEY is set)
//   localTranscriber:  our own IndicConformer service, stt/server.py (STT_URL)

/** Why a transcription failed; the app maps these to HTTP errors. */
export type SttFailure = 'unavailable' | 'bad_audio' | 'rate_limited' | 'failed';

export class SttError extends Error {
  readonly kind: SttFailure;
  constructor(kind: SttFailure, message: string) { super(message); this.kind = kind; }
}

export interface Transcriber {
  /** Short label for logs, e.g. "Sarvam saaras:v4". */
  readonly label: string;
  /** 16 kHz mono WAV in, text out. `hints` are words likely to be spoken (customer names). */
  transcribe(wav: Uint8Array<ArrayBuffer>, hints: string[]): Promise<string>;
  /** Open a connection now (the shopkeeper started speaking), so the transcription doesn't wait for one. */
  warm?(): void;
}

type Log = (msg: string) => void;

import { post, warm as warmUrl, encodeForm } from './net.ts';

/**
 * Loudness of the loudest 30 ms window of a 16-bit PCM WAV, as RMS in 0..1 (0 if it isn't one).
 * Speech services make words up from silence (Sarvam returned a customer's name for 1 s of
 * silence), so recordings below MIN_SPEECH_RMS are never sent.
 */
export function loudestRms(wav: Uint8Array): number {
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (o: number) => String.fromCharCode(wav[o]!, wav[o + 1]!, wav[o + 2]!, wav[o + 3]!);
  if (wav.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return 0;
  let rate = 16000, bits = 0, start = -1, len = 0;
  for (let o = 12; o + 8 <= wav.length; ) {
    const size = v.getUint32(o + 4, true);
    if (tag(o) === 'fmt ' && o + 24 <= wav.length) { rate = v.getUint32(o + 12, true); bits = v.getUint16(o + 22, true); }
    if (tag(o) === 'data') { start = o + 8; len = Math.min(size, wav.length - start); break; }
    o += 8 + size + (size & 1);
  }
  if (bits !== 16 || start < 0) return 0;
  const n = Math.floor(len / 2), win = Math.max(1, Math.round(rate * 0.03));
  let best = 0;
  for (let w = 0; w < n; w += win) {
    let sum = 0;
    const end = Math.min(n, w + win);
    for (let i = w; i < end; i++) { const x = v.getInt16(start + i * 2, true) / 32768; sum += x * x; }
    best = Math.max(best, Math.sqrt(sum / (end - w)));
  }
  return best;
}

/** About -40 dBFS: quieter than any speech close to a phone mic, louder than a silent room. */
export const MIN_SPEECH_RMS = 0.01;

// ---------- Sarvam ----------

export const SARVAM_MODES = ['codemix', 'transcribe', 'translit'] as const;
export type SarvamMode = (typeof SARVAM_MODES)[number];

export interface SarvamOptions {
  apiKey: string;
  /** default saaras:v4 */
  model?: string;
  /**
   * codemix (default): Tamil words in Tamil script, English words in English, numbers as digits.
   * transcribe: everything in Tamil script, numbers as digits.  translit: everything in Latin letters.
   */
  mode?: SarvamMode;
  /** default ta-IN; "unknown" lets Sarvam detect the language. */
  languageCode?: string;
  /** default https://api.sarvam.ai (tests point this at a fake). */
  baseUrl?: string;
  timeoutMs?: number;
  log?: Log;
}

/** Sarvam accepts up to 50 key terms of at most 64 characters each. */
const MAX_KEYTERMS = 50;
const MAX_KEYTERM_LEN = 64;

export function sarvamTranscriber(o: SarvamOptions): Transcriber {
  const model = o.model || 'saaras:v4';
  const mode = o.mode ?? 'codemix';
  const url = `${(o.baseUrl || 'https://api.sarvam.ai').replace(/\/$/, '')}/speech-to-text`;
  const log = o.log ?? (() => {});

  return {
    label: `Sarvam ${model} (${mode})`,
    warm: () => warmUrl(url),
    async transcribe(wav, hints) {
      const form = new FormData();
      form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
      form.append('model', model);
      form.append('mode', mode);
      form.append('language_code', o.languageCode || 'ta-IN');
      const terms = [...new Set(hints.map((h) => h.trim()).filter((h) => h && h.length <= MAX_KEYTERM_LEN))].slice(0, MAX_KEYTERMS);
      // Key terms are a saaras:v4 feature; other models reject the field.
      if (terms.length && model === 'saaras:v4') form.append('keyterms', JSON.stringify(terms));

      let r: { ok: boolean; status: number; text: string };
      try {
        const { body, type } = await encodeForm(form);
        const res = await post(url, { 'api-subscription-key': o.apiKey, 'content-type': type }, body, o.timeoutMs ?? 30_000);
        r = { ...res, ok: res.status >= 200 && res.status < 300 };
      } catch (e) {
        log(`transcribe: Sarvam unreachable: ${String(e)}`);
        throw new SttError('unavailable', 'speech service is not reachable');
      }
      const out = (() => { try { return JSON.parse(r.text); } catch { return {}; } })() as { transcript?: unknown; request_id?: unknown; error?: { code?: unknown; request_id?: unknown } };
      if (r.ok && typeof out.transcript === 'string') return out.transcript;

      // Log Sarvam's error code and request id (never the audio or the key) so support can trace it.
      const code = String(out.error?.code ?? 'unknown');
      log(`transcribe: Sarvam ${r.status} ${code} request_id=${String(out.error?.request_id ?? out.request_id ?? '-')}`);
      if (r.status === 401 || r.status === 403 || code === 'invalid_api_key_error' || code === 'authentication_error') {
        log('transcribe: check SARVAM_API_KEY');
        throw new SttError('unavailable', 'speech service is not set up correctly');
      }
      if (r.status === 402 || code === 'insufficient_quota_error') {
        log('transcribe: Sarvam credits are used up — top up at dashboard.sarvam.ai');
        throw new SttError('unavailable', 'speech service is out of credit');
      }
      if (r.status === 429) throw new SttError('rate_limited', 'speech service is busy, wait a moment');
      if (r.status === 400 || r.status === 422) throw new SttError('bad_audio', 'could not read that recording');
      throw new SttError('failed', 'speech service failed');
    },
  };
}

// ---------- local IndicConformer (stt/server.py) ----------

export function localTranscriber(baseUrl: string, log: Log = () => {}): Transcriber {
  const url = baseUrl.replace(/\/$/, '');
  return {
    label: `IndicConformer at ${url}`,
    async transcribe(wav) {
      let r: Response;
      try {
        r = await fetch(`${url}/transcribe?lang=ta`, {
          method: 'POST', body: wav, headers: { 'content-type': 'audio/wav' }, signal: AbortSignal.timeout(30_000),
        });
      } catch (e) {
        log(`transcribe: speech service unreachable: ${String(e)}`);
        throw new SttError('unavailable', 'speech service is not running');
      }
      const out = await r.json().catch(() => ({})) as { text?: unknown; error?: unknown };
      if (r.status === 400) throw new SttError('bad_audio', String(out.error ?? 'bad audio'));
      if (!r.ok || typeof out.text !== 'string') throw new SttError('failed', 'speech service failed');
      return out.text;
    },
  };
}

// ---------- Groq Whisper (free tier, no card: console.groq.com) ----------

export interface GroqSttOptions {
  apiKey: string;
  /** default whisper-large-v3 */
  model?: string;
  /** default ta (Tamil). Whisper keeps English words in English even on ta. */
  language?: string;
  /** default https://api.groq.com/openai/v1 (tests point this at a fake) */
  baseUrl?: string;
  timeoutMs?: number;
  log?: Log;
}

/**
 * OpenAI-compatible speech-to-text on Groq's free tier. Better Tamil and Tanglish than the browser's
 * own recognition, and unlike Sarvam it needs no credit and no paid key.
 *
 * Customer names go in `prompt`, which is how Whisper is told words to expect — the same job Sarvam's
 * key terms do, so "Ravi anna" is spelled the same way every time instead of drifting.
 */
export function groqTranscriber(o: GroqSttOptions): Transcriber {
  const model = o.model || 'whisper-large-v3';
  const url = `${(o.baseUrl || 'https://api.groq.com/openai/v1').replace(/\/$/, '')}/audio/transcriptions`;
  const log = o.log ?? (() => {});

  return {
    label: `Groq ${model}`,
    warm: () => warmUrl(url),
    async transcribe(wav, hints) {
      const form = new FormData();
      form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
      form.append('model', model);
      form.append('language', o.language || 'ta');
      form.append('response_format', 'json');
      // temperature 0: Whisper otherwise guesses words into quiet patches.
      form.append('temperature', '0');
      const names = [...new Set(hints.map((h) => h.trim()).filter(Boolean))].slice(0, 50);
      if (names.length) form.append('prompt', `Shop customer names: ${names.join(', ')}.`);

      let r: { status: number; text: string };
      try {
        const { body, type } = await encodeForm(form);
        r = await post(url, { authorization: `Bearer ${o.apiKey}`, 'content-type': type }, body, o.timeoutMs ?? 30_000);
      } catch (e) {
        log(`transcribe: Groq unreachable: ${String(e)}`);
        throw new SttError('unavailable', 'speech service is not reachable');
      }

      const out = (() => { try { return JSON.parse(r.text); } catch { return {}; } })() as { text?: unknown; error?: { message?: unknown; code?: unknown } };
      if (r.status >= 200 && r.status < 300 && typeof out.text === 'string') return out.text;

      // Log Groq's error (never the audio or the key) so this can be traced.
      const code = String(out.error?.code ?? out.error?.message ?? 'unknown').slice(0, 120);
      log(`transcribe: Groq ${r.status} ${code}`);
      if (r.status === 401 || r.status === 403) {
        log('transcribe: check GROQ_API_KEY (console.groq.com -> API Keys)');
        throw new SttError('unavailable', 'speech service is not set up correctly');
      }
      if (r.status === 404) {
        log(`transcribe: Groq has no model "${model}" — set GROQ_STT_MODEL to one it serves`);
        throw new SttError('unavailable', 'speech service is not set up correctly');
      }
      if (r.status === 429) throw new SttError('rate_limited', 'speech service is busy, wait a moment');
      if (r.status === 400 || r.status === 413 || r.status === 422) throw new SttError('bad_audio', 'could not read that recording');
      throw new SttError('failed', 'speech service failed');
    },
  };
}
