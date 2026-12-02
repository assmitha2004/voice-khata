// Start the Voice Khata server:  npm start
//   PORT            (default 3000)
//   DATABASE_PATH   (default ./khata.db)
//   BACKUP_DIR      daily checked backups, last 30 kept (default ./backups; put it on another disk/USB/synced folder)
//   BACKUP_KEEP     how many daily backups to keep (default 30)
//   PUBLIC_URL      base URL for customer links (default http://localhost:PORT)
//   ANTHROPIC_API_KEY  optional; without it drafts use the offline rules
//   SARVAM_API_KEY  optional; server speech-to-text with Sarvam AI (recommended for Tamil)
//     SARVAM_MODEL  (default saaras:v4)   SARVAM_MODE  codemix (default) | transcribe | translit
//   STT_URL         optional alternative, e.g. http://127.0.0.1:8765 (stt/server.py, IndicConformer)
//                   neither set = the browser's own speech recognition
//   CLAUDE_MODEL    claude-opus-5-5 (default) or claude-haiku-5-5; compare with `npm run compare-models`
//   OLLAMA_MODEL    optional free local model instead of Claude, e.g. gemma4:e4b (used only without ANTHROPIC_API_KEY)
//   OLLAMA_URL      default http://127.0.0.1:11434
import { createServer } from 'node:http';
import Anthropic from '@anthropic-ai/sdk';
import { openDb } from '../db.ts';
import { createApp } from './app.ts';
import { scheduleBackups } from '../backup.ts';
import { MODEL, MODELS } from '../parse/index.ts';
import { SARVAM_MODES, localTranscriber, sarvamTranscriber, type SarvamMode, type Transcriber } from './stt.ts';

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
  : process.env.STT_URL ? localTranscriber(process.env.STT_URL, log)
  : null;

const localModel = !anthropic && process.env.OLLAMA_MODEL
  ? { url: process.env.OLLAMA_URL || 'http://127.0.0.1:11434', model: process.env.OLLAMA_MODEL }
  : null;

const app = createApp({ db, anthropic, claudeModel, localModel, transcriber, publicUrl: process.env.PUBLIC_URL ?? `http://localhost:${port}` });
const server = createServer((req, res) => void app(req, res));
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
server.listen(port, () => {
  console.log(`Voice Khata listening on http://localhost:${port}  (AI drafts: ${anthropic ? `Claude ${claudeModel}` : localModel ? `local ${localModel.model} at ${localModel.url}` : 'offline rules'}; speech: ${transcriber ? transcriber.label : 'browser'})`);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { stopBackups(); server.close(() => { db.close(); process.exit(0); }); });
}
