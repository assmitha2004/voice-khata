// Records the microphone as 16 kHz mono 16-bit WAV: what Sarvam and IndicConformer expect.
// Uses ScriptProcessorNode (works in every browser and needs no extra script file, which keeps the CSP strict).

const TARGET_RATE = 16000;

/**
 * Start recording. Returns { stop, finished }:
 *  - stop() ends the recording early;
 *  - finished resolves with a WAV Blob when stopped: by stop(), after maxMs, or (autoStop) once the
 *    speaker has talked and then gone quiet for quietMs, or nobody spoke within waitMs.
 * Shorter audio = quicker text back, and no need to tap stop.
 */
export async function startRecording({ maxMs = 15000, autoStop = true, quietMs = 1200, waitMs = 6000 } = {}) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const source = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const chunks = [];
  const vad = autoStop ? silenceDetector({ rate: ctx.sampleRate, quietMs, waitMs }) : null;
  proc.onaudioprocess = (e) => {
    const block = new Float32Array(e.inputBuffer.getChannelData(0));
    chunks.push(block);
    if (vad?.(block)) setTimeout(stop, 0);
  };
  source.connect(proc);
  proc.connect(ctx.destination); // required for onaudioprocess to fire; the output is silence

  let resolve;
  const finished = new Promise((r) => { resolve = r; });
  let stopped = false;
  const timer = setTimeout(stop, maxMs);

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    proc.disconnect();
    source.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    const rate = ctx.sampleRate;
    ctx.close();
    resolve(encodeWav(downsample(concat(chunks), rate, TARGET_RATE), TARGET_RATE));
  }
  return { stop, finished };
}

/**
 * Feed it blocks of samples; it returns true when the recording should end: speech was heard and then
 * quietMs of quiet followed, or nothing louder than the background came in waitMs.
 * "Speech" is measured against the room's own background noise (from the first blocks), so a noisy
 * shop doesn't keep it recording forever and a quiet one doesn't cut people off.
 */
export function silenceDetector({ rate, quietMs = 1200, waitMs = 6000 }) {
  let elapsed = 0, quietFor = 0, spoke = false, floor = Infinity;
  return (block) => {
    const ms = (block.length / rate) * 1000;
    elapsed += ms;
    let sum = 0;
    for (let i = 0; i < block.length; i++) sum += block[i] * block[i];
    const rms = Math.sqrt(sum / block.length);
    // Background level: the quietest recent block (pauses between words pull it down), rising only slowly
    // if the room gets louder, and capped so someone talking from the very first moment still counts as speech.
    floor = Math.min(0.01, rms < floor ? rms : Math.min(rms, floor * 1.01 + 1e-5));
    const loud = rms > Math.max(0.015, floor * 3);
    if (loud) { spoke = true; quietFor = 0; } else quietFor += ms;
    return spoke ? quietFor >= quietMs : elapsed >= waitMs;
  };
}

function concat(chunks) {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/** Average each block of input samples into one output sample (a simple low-pass, so no aliasing). */
export function downsample(input, fromRate, toRate) {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    out[i] = end > start ? sum / (end - start) : 0;
  }
  return out;
}

/** 16-bit PCM mono WAV. */
export function encodeWav(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}
