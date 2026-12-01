import { useState } from 'react';
import { mediaUrl } from '../lib/media';

/** "Play what was said" / "See bill" for an entry. Loads only when tapped. */
export function Proof({ voiceId, photoId, publicToken, transcript }: { voiceId?: string | null; photoId?: string | null; publicToken?: string; transcript?: string | null }) {
  const [audio, setAudio] = useState<string | null>(null);
  const [img, setImg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!voiceId && !photoId) return null;
  const load = async (id: string, set: (u: string) => void) => {
    try { set(await mediaUrl(id, publicToken)); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="proof">
      {voiceId && (audio
        ? <audio src={audio} controls autoPlay />
        : <button className="link-btn" onClick={() => load(voiceId, setAudio)}>🔊 Play what was said{transcript ? ` (“${transcript}”)` : ''}</button>)}
      {photoId && (img
        ? <img src={img} alt="Bill" />
        : <button className="link-btn" onClick={() => load(photoId, setImg)}>📄 See bill photo</button>)}
      {err && <span className="meta">{err}</span>}
    </div>
  );
}
