import { TOKEN_KEY } from './api';

const base = import.meta.env.VITE_API_URL ?? '/api';

/** Shrinks a photo on the phone before upload: longest side 1000 px, WebP (~100-200 KB). */
export async function compressImage(file: File, maxSide = 1000, quality = 0.72): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', quality));
  if (blob && blob.type === 'image/webp') return blob;
  return (await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality)))!; // Safari without WebP encoding
}

function authHeader(): Record<string, string> {
  try { const t = localStorage.getItem(TOKEN_KEY); return t ? { Authorization: `Bearer ${t}` } : {}; } catch { return {}; }
}

export async function uploadRaw<T>(path: string, blob: Blob): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': blob.type || 'application/octet-stream', ...authHeader() }, body: blob });
  } catch {
    throw new Error('No internet connection. Please try again.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.error?.message ?? `Upload failed (${res.status})`), { code: data?.error?.code, status: res.status });
  return data as T;
}

/** Loads an authenticated media file as a blob: URL (for <audio>/<img>). */
export async function mediaUrl(id: string, publicToken?: string): Promise<string> {
  const path = publicToken ? `/public/c/${publicToken}/media/${id}` : `/media/${id}`;
  const res = await fetch(`${base}${path}`, { headers: publicToken ? {} : authHeader() });
  if (!res.ok) throw new Error('This file is no longer available');
  return URL.createObjectURL(await res.blob());
}

/** Speaks a reply out loud, in Tamil when a Tamil voice is available on the phone. */
export function speak(en: string, ta: string, lang: 'ta' | 'en') {
  if (!('speechSynthesis' in window)) return;
  const voices = window.speechSynthesis.getVoices();
  const taVoice = voices.find((v) => v.lang?.toLowerCase().startsWith('ta'));
  const useTa = lang === 'ta' && !!taVoice;
  const u = new SpeechSynthesisUtterance(useTa ? ta : en);
  u.lang = useTa ? 'ta-IN' : 'en-IN';
  if (useTa) u.voice = taVoice!;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(u);
}

/** Chooses a recording format the browser supports and the speech API accepts. */
export function recorderMime(): string {
  const options = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'];
  return options.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) ?? '';
}
