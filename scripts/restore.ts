// Put a backup back in place of the live notebook:   npm run restore -- backups/khata-2026-12-01.db
// Stop the app first (Ctrl+C). The current notebook is kept as khata.db.before-restore-<time>, so nothing is lost.
import { copyFileSync, existsSync, renameSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { checkBackup, listBackups } from '../src/backup.ts';

const target = process.env.DATABASE_PATH ?? './khata.db';
const from = process.argv[2];
if (!from) {
  console.log('Usage: npm run restore -- <backup file>\n\nBackups available:');
  for (const b of listBackups(process.env.BACKUP_DIR || './backups')) console.log(`  ${b.file}  (${Math.round(b.bytes / 1024)} KB)`);
  process.exit(1);
}
if (!existsSync(from)) { console.error(`No such file: ${from}`); process.exit(1); }

const port = Number(process.env.PORT ?? 3000);
const running = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) }).then(() => true, () => false);
if (running) { console.error(`The app is still running on port ${port}. Stop it (Ctrl+C) and run this again.`); process.exit(1); }

const counts = checkBackup(from);
console.log(`Backup is healthy: ${counts.customers} customers, ${counts.entries} entries.`);

if (existsSync(target)) {
  // Fold the write-ahead log into the file so the saved copy is complete.
  const live = new DatabaseSync(target);
  live.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  live.close();
  const keep = `${target}.before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  renameSync(target, keep);
  console.log(`Current notebook kept as ${keep}`);
}
for (const ext of ['-wal', '-shm']) rmSync(target + ext, { force: true });
copyFileSync(from, target);
console.log(`Restored ${from} -> ${target}. Start the app with: npm start`);
