"""Voice Khata speech-to-text service: AI4Bharat IndicConformer, run locally.

    stt/.venv/bin/python stt/server.py

Listens on 127.0.0.1 only (default port 8765); the Node server is the only client.
  GET  /health                -> {"ok": true, "model": ..., "ready": bool}
  POST /transcribe?lang=ta    body: WAV, 16 kHz, mono, 16-bit PCM  -> {"text": "..."}

Env:
  STT_PORT     default 8765
  STT_DECODER  rnnt (default, more accurate) or ctc (faster)
  HF_TOKEN     Hugging Face token; the model is gated, so accept its terms on
               huggingface.co first (or run `huggingface-cli login` once instead)
"""

import io
import json
import os
import sys
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import numpy as np
import torch
from transformers import AutoModel

MODEL_ID = "ai4bharat/indic-conformer-600m-multilingual"
SAMPLE_RATE = 16000
MAX_SECONDS = 30
MAX_BODY = 44 + SAMPLE_RATE * 2 * MAX_SECONDS  # WAV header + 30 s of 16-bit mono
# The 22 languages IndicConformer supports (no English: Tanglish comes out in Tamil script).
LANGS = {"as", "bn", "brx", "doi", "gu", "hi", "kn", "kok", "ks", "mai", "ml", "mni",
         "mr", "ne", "or", "pa", "sa", "sat", "sd", "ta", "te", "ur"}
DECODER = os.environ.get("STT_DECODER", "rnnt")
if DECODER not in ("rnnt", "ctc"):
    sys.exit("STT_DECODER must be rnnt or ctc")

print(f"loading {MODEL_ID} (first run downloads it; this can take a few minutes)...", flush=True)
t0 = time.time()
# trust_remote_code: the model's own loading code from the AI4Bharat repo, as their model card instructs.
try:
    model = AutoModel.from_pretrained(MODEL_ID, trust_remote_code=True)
except Exception as e:
    if "gated" in str(e).lower() or "401" in str(e) or "403" in str(e):
        sys.exit(
            f"\nCannot download {MODEL_ID}: it is gated.\n"
            f"  1. Log in at https://huggingface.co and accept the terms on https://huggingface.co/{MODEL_ID}\n"
            "  2. Create a Read token (Settings -> Access Tokens)\n"
            "  3. Start again with:  HF_TOKEN=hf_... stt/.venv/bin/python stt/server.py\n"
        )
    raise
print(f"model ready in {time.time() - t0:.0f}s, decoder={DECODER}", flush=True)
infer_lock = threading.Lock()  # one transcription at a time; the model isn't documented as thread-safe


class BadRequest(Exception):
    pass


def read_wav(data: bytes) -> torch.Tensor:
    """Parse a 16 kHz mono 16-bit PCM WAV into a (1, samples) float tensor in [-1, 1]."""
    try:
        with wave.open(io.BytesIO(data), "rb") as w:
            if w.getnchannels() != 1 or w.getsampwidth() != 2 or w.getframerate() != SAMPLE_RATE:
                raise BadRequest("audio must be 16 kHz mono 16-bit PCM WAV")
            frames = w.readframes(w.getnframes())
    except (wave.Error, EOFError) as e:
        raise BadRequest(f"not a valid WAV file: {e}") from e
    samples = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    if samples.size < SAMPLE_RATE // 4:
        raise BadRequest("audio too short")
    return torch.from_numpy(samples).unsqueeze(0)


def transcribe(wav: torch.Tensor, lang: str) -> str:
    with infer_lock, torch.inference_mode():
        out = model(wav, lang, DECODER)
    if isinstance(out, (list, tuple)):
        out = out[0] if out else ""
    return str(out).strip()


class Handler(BaseHTTPRequestHandler):
    def _send(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if urlparse(self.path).path == "/health":
            self._send(200, {"ok": True, "model": MODEL_ID, "decoder": DECODER, "ready": True})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        url = urlparse(self.path)
        if url.path != "/transcribe":
            return self._send(404, {"error": "not found"})
        lang = parse_qs(url.query).get("lang", ["ta"])[0]
        if lang not in LANGS:
            return self._send(400, {"error": f"unsupported language {lang!r}"})
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            return self._send(413, {"error": f"audio must be 1 byte to {MAX_SECONDS} s"})
        try:
            started = time.time()
            text = transcribe(read_wav(self.rfile.read(length)), lang)
            ms = int((time.time() - started) * 1000)
            self._send(200, {"text": text, "ms": ms})
        except BadRequest as e:
            self._send(400, {"error": str(e)})
        except Exception as e:  # never crash the service on one bad request
            print(f"transcribe failed: {e!r}", file=sys.stderr, flush=True)
            self._send(500, {"error": "transcription failed"})

    def log_message(self, fmt, *args):  # one short line per request, no audio or text logged
        print(f"{self.command} {urlparse(self.path).path} {args[1] if len(args) > 1 else ''}", flush=True)


if __name__ == "__main__":
    port = int(os.environ.get("STT_PORT", "8765"))
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"speech-to-text listening on http://127.0.0.1:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
