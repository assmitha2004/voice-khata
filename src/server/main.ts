// Start the Voice Khata server:  npm start
//   PORT            (default 3000)
//   DATABASE_PATH   (default ./khata.db)
//   BACKUP_DIR      daily checked backups, last 30 kept (default ./backups; put it on another disk/USB/synced folder)
//   BACKUP_KEEP     how many daily backups to keep (default 30)
//   HTTPS_PORT      (default 3443) https is served too when certs/server.crt exists (make it with: npm run cert)
//   CERT_DIR        (default ./certs)
//   PUBLIC_URL      base URL for customer links (default http://localhost:PORT)
//   DEMO_SEED=1     seed a ready-made demo shop into an empty notebook, and offer it at GET /api/demo
//   GROQ_API_KEY    free hosted AI, no credit card (console.groq.com -> API Keys). Gives BOTH:
//                   speech-to-text (Whisper large-v3) and smart drafts/replies. Recommended.
//     GROQ_MODEL    chat model (default: the best one Groq is serving, asked for at startup)
//     GROQ_STT_MODEL  (default whisper-large-v3)   GROQ_STT_LANG  (default ta)
//   ANTHROPIC_API_KEY  optional; without it drafts use the offline rules
//   SARVAM_API_KEY  optional; server speech-to-text with Sarvam AI (recommended for Tamil)
//     SARVAM_MODEL  (default saaras:v4)   SARVAM_MODE  codemix (default) | transcribe | translit
//   STT_URL         optional alternative, e.g. http://127.0.0.1:8765 (stt/server.py, IndicConformer)
//                   neither set = the browser's own speech recognition
//   CLAUDE_MODEL    claude-opus-5-5 (default) or claude-haiku-5-5; compare with `npm run compare-models`
//   OLLAMA_MODEL    optional free local model instead of Claude, e.g. gemma4:e4b (used only without ANTHROPIC_API_KEY)
//   OLLAMA_URL      default http://127.0.0.1:11434
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { existsSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { openDb } from '../db.ts';
import { createApp } from './app.ts';
import { scheduleBackups } from '../backup.ts';
import { seedDemo } from '../demo.ts';
import { MODEL, MODELS, listGroqModels, chooseModel, GROQ_CHAT_PREFERENCE } from '../parse/index.ts';
import { warmLocalModel } from '../parse/local.ts';
import { sarvamSpeaker } from './tts.ts';
import { SARVAM_MODES, localTranscriber, sarvamTranscriber, groqTranscriber, type SarvamMode, type Transcriber } from './stt.ts';

const port = Number(process.env.PORT ?? 3000);
const db = openDb(process.env.DATABASE_PATH ?? './khata.db');
const anthropic = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;
const claudeModel = process.env.CLAUDE_MODEL || MODEL;
if (!(MODELS as readonly string[]).includes(claudeModel)) {
  console.error(`CLAUDE_MODEL must be one of: ${MODELS.join(', ')}`);
  process.exit(1);
}

const sarvamMode = process.env.SARVAM_MODE || 'codemix';
if (!(SARVAM_MODES as readonly string[]).includes(sarvamMode)) {
  console.error(`SARVAM_MODE must be one of: ${SARVAM_MODES.join(', ')}`);
  process.exit(1);
}
const log = (m: string) => console.log(m);
const transcriber: Transcriber | null =
  process.env.SARVAM_API_KEY ? sarvamTranscriber({ apiKey: process.env.SARVAM_API_KEY, model: process.env.SARVAM_MODEL, mode: sarvamMode as SarvamMode, log })
  : process.env.GROQ_API_KEY ? groqTranscriber({ apiKey: process.env.GROQ_API_KEY, model: process.env.GROQ_STT_MODEL, language: process.env.GROQ_STT_LANG, log })
  : process.env.STT_URL ? localTranscriber(process.env.STT_URL, log)
  : null;

// Natural Tamil voice for replies (same Sarvam key). SARVAM_VOICE=off keeps the phone's own voice.
const speaker = process.env.SARVAM_API_KEY && process.env.SARVAM_VOICE !== 'off'
  ? sarvamSpeaker({ apiKey: process.env.SARVAM_API_KEY, voice: process.env.SARVAM_VOICE, model: process.env.SARVAM_TTS_MODEL, pace: process.env.SARVAM_PACE ? Number(process.env.SARVAM_PACE) : undefined, log })
  : null;

// Free hosted AI (Groq). `model` is replaced below with whatever Groq is actually serving, unless
// GROQ_MODEL pins one — Groq retires model ids every few months and a pinned dead id breaks drafts.
const groqModel = !anthropic && process.env.GROQ_API_KEY
  ? { apiKey: process.env.GROQ_API_KEY, model: process.env.GROQ_MODEL || GROQ_CHAT_PREFERENCE[0] }
  : null;

const localModel = !anthropic && !groqModel && process.env.OLLAMA_MODEL
  ? { url: process.env.OLLAMA_URL || 'http://127.0.0.1:11434', model: process.env.OLLAMA_MODEL }
  : null;

// DEMO_SEED=1: put a ready-made shop in an empty notebook so the public link opens into a real
// khata. Runs at every startup because the free hosting plan wipes the disk when it sleeps.
const demoToken = process.env.DEMO_SEED === '1' ? seedDemo(db, log) : null;

const app = createApp({ db, anthropic, claudeModel, groqModel, localModel, transcriber, speaker, demoToken, publicUrl: process.env.PUBLIC_URL ?? process.env.RENDER_EXTERNAL_URL ?? `http://localhost:${port}` });
// HTTPS (phones only allow the mic on https): on when `npm run cert` has made certs/.
const certDir = process.env.CERT_DIR || './certs';
const tls = existsSync(join(certDir, 'server.crt')) && existsSync(join(certDir, 'server.key'))
  ? { cert: readFileSync(join(certDir, 'server.crt')), key: readFileSync(join(certDir, 'server.key')) }
  : null;
const httpsPort = Number(process.env.HTTPS_PORT ?? 3443);
// The phone downloads the local CA's certificate (public, safe to share) to trust our https. Never the keys.
const caFile = join(certDir, 'ca.crt');
const handle = (req: IncomingMessage, res: ServerResponse) => {
  if (req.method === 'GET' && req.url === '/ca.crt' && existsSync(caFile)) {
    res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="voice-khata-ca.crt"' });
    res.end(readFileSync(caFile));
    return;
  }
  void app(req, res);
};
const server = createServer(handle);
const httpsServer = tls ? createHttpsServer(tls, handle) : null;
httpsServer?.on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `HTTPS port ${httpsPort} is already in use; https is off (set HTTPS_PORT to another port).` : `HTTPS failed: ${e.message}`);
});
server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\nPort ${port} is already in use — Voice Khata (or another program) is already running.\n`
      + `  • If it's Voice Khata: just open http://localhost:${port}\n`
      + `  • To restart it: press Ctrl+C in the window where it runs (or: kill $(lsof -t -i :${port})), then npm start\n`
      + `  • To run a second copy: PORT=3001 npm start\n`);
    db.close();
    process.exit(1);
  }
  throw e;
});
const backupDir = process.env.BACKUP_DIR || './backups';
const stopBackups = scheduleBackups(db, backupDir, log, Number(process.env.BACKUP_KEEP) || 30);
httpsServer?.listen(httpsPort);
if (localModel && process.env.OLLAMA_WARMUP !== '0') void warmLocalModel(localModel, log);
// Ask Groq which models it serves today and take the best one we know (unless GROQ_MODEL pins it).
// Runs in the background so a slow or offline check never delays the server coming up.
if (groqModel && !process.env.GROQ_MODEL) {
  void listGroqModels({ apiKey: groqModel.apiKey }).then((available) => {
    if (!available.length) { log(`Groq: could not list models; using ${groqModel.model}`); return; }
    const picked = chooseModel(available, GROQ_CHAT_PREFERENCE);
    if (picked !== groqModel.model) log(`Groq: using ${picked}`);
    groqModel.model = picked;
  });
}
server.listen(port, () => {
  const lan = Object.entries(networkInterfaces()).filter(([name]) => !/^(docker|br-|veth|virbr|tailscale)/.test(name))
    .flatMap(([, l]) => l ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)).map((a) => a.address);
  console.log(`Voice Khata listening on http://localhost:${port}  (AI drafts: ${anthropic ? `Claude ${claudeModel}` : groqModel ? `Groq ${groqModel.model}` : localModel ? `local ${localModel.model} at ${localModel.url}` : 'offline rules'}; speech: ${transcriber ? transcriber.label : 'browser'}; voice: ${speaker ? speaker.label : 'phone'})`);
  if (httpsServer) console.log(`  On your phone (same Wi-Fi), with the mic: ${lan.map((ip) => `https://${ip}:${httpsPort}`).join('  ') || `https://<this computer's IP>:${httpsPort}`}`);
  else console.log(`  Phone mic needs https: run  npm run cert  once, then restart.`);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { stopBackups(); httpsServer?.close(); server.close(() => { db.close(); process.exit(0); }); });
}
