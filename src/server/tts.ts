// Text -> speech with Sarvam AI (Bulbul): a natural Tamil voice, far clearer than the phone/PC built-in one.
// Same SARVAM_API_KEY as speech-to-text. Replies repeat a lot ("சரியா?", "சேமிச்சாச்சு."), so answers are
// kept in a small in-memory cache: a repeated sentence costs nothing and plays at once.

import { post, warm as warmUrl } from './net.ts';

export class TtsError extends Error {}

export interface Speaker {
  label: string;
  /** MP3 audio of `text` read in `lang` ('ta' or 'en'). */
  /** pace: 0.5–1.5, slower is clearer (default from the options, else 1). */
  speak(text: string, lang: 'ta' | 'en', pace?: number): Promise<Uint8Array>;
  /** Open a connection now, so the next reply doesn't wait for one. */
  warm?(): void;
}

export interface SarvamTtsOptions {
  apiKey: string;
  /** default bulbul:v4-flash */
  model?: string;
  /** default vijay_ta_narration (a Tamil voice; also reads English and Tanglish) */
  voice?: string;
  /** 0.5–2.0, default 1 */
  pace?: number;
  baseUrl?: string;
  timeoutMs?: number;
  cacheSize?: number;
  log?: (s: string) => void;
}

export const MAX_SPEAK_CHARS = 1000;

export function sarvamSpeaker(o: SarvamTtsOptions): Speaker {
  const model = o.model || 'bulbul:v4-flash';
  const voice = o.voice || 'vijay_ta_narration';
  const url = `${(o.baseUrl || 'https://api.sarvam.ai').replace(/\/$/, '')}/text-to-speech`;
  const log = o.log ?? (() => {});
  const cache = new Map<string, Uint8Array>();
  const cacheSize = o.cacheSize ?? 300;

  return {
    label: `Sarvam ${model} (${voice})`,
    warm: () => warmUrl(url),
    async speak(text, lang, pace) {
      const p = Math.round((pace ?? o.pace ?? 1) * 100) / 100;
      const key = `${lang}\n${p}\n${text}`;
      const hit = cache.get(key);
      if (hit) { cache.delete(key); cache.set(key, hit); return hit; } // most recently used goes last

      let r: { ok: boolean; status: number; text: string };
      try {
        const body = new TextEncoder().encode(JSON.stringify({
            text, model, speaker: voice,
            language_code: lang === 'ta' ? 'ta-IN' : 'en-IN',
            pace: p,
            enable_preprocessing: true, // reads "80" and "₹" as words
            output_audio_codec: 'mp3', speech_sample_rate: 24000,
          }));
        const res = await post(url, { 'api-subscription-key': o.apiKey, 'content-type': 'application/json' }, body, o.timeoutMs ?? 15_000);
        r = { ...res, ok: res.status >= 200 && res.status < 300 };
      } catch (e) {
        log(`speak: Sarvam unreachable: ${String(e)}`);
        throw new TtsError('voice service is not reachable');
      }
      const out = (() => { try { return JSON.parse(r.text); } catch { return {}; } })() as { audios?: unknown; request_id?: unknown; error?: { code?: unknown; message?: unknown; request_id?: unknown } };
      const b64 = Array.isArray(out.audios) && typeof out.audios[0] === 'string' ? out.audios[0] : null;
      if (!r.ok || !b64) {
        log(`speak: Sarvam ${r.status} ${String(out.error?.code ?? 'unknown')} ${String(out.error?.message ?? '').slice(0, 200)} request_id=${String(out.error?.request_id ?? out.request_id ?? '-')}`);
        throw new TtsError('voice service failed');
      }
      const audio = new Uint8Array(Buffer.from(b64, 'base64'));
      cache.set(key, audio);
      if (cache.size > cacheSize) cache.delete(cache.keys().next().value!);
      return audio;
    },
  };
}
