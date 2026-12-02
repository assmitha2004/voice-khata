// Backups of the whole notebook (all shops): one consistent copy per day, checked, last 30 kept.
// Uses SQLite's VACUUM INTO, which makes a clean snapshot while the app keeps running.
// Put BACKUP_DIR on another disk (USB drive, second disk, synced folder) to survive a disk failure.
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DB } from './db.ts';

const NAME = /^khata-(\d{4}-\d{2}-\d{2})\.db$/;

/** Today's date in India ("2026-12-02"): backups are named by the shop's day. */
export function istDate(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

export interface BackupResult { file: string; bytes: number; customers: number; entries: number }

/** Is this file a healthy copy of the notebook? Returns its counts, or throws. */
export function checkBackup(file: string): { customers: number; entries: number } {
  const b = new DatabaseSync(file, { readOnly: true });
  try {
    const ok = (b.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check;
    if (ok !== 'ok') throw new Error(`backup failed the integrity check: ${ok}`);
    const n = (t: string) => (b.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    return { customers: n('customers'), entries: n('entries') };
  } finally {
    b.close();
  }
}

/** Make today's backup (replacing an older one from today), check it, and delete copies past `keep` days. */
export function backupNow(db: DB, dir: string, opts: { keep?: number; now?: Date } = {}): BackupResult {
  mkdirSync(dir, { recursive: true });
  const day = istDate(opts.now);
  const file = join(dir, `khata-${day}.db`);
  const tmp = `${file}.tmp`;
  rmSync(tmp, { force: true });
  db.prepare('VACUUM INTO ?').run(tmp);
  // Never replace a good backup with a bad one: check first, then swap in.
  const counts = checkBackup(tmp);
  const live = {
    customers: (db.prepare('SELECT COUNT(*) AS n FROM customers').get() as { n: number }).n,
    entries: (db.prepare('SELECT COUNT(*) AS n FROM entries').get() as { n: number }).n,
  };
  if (counts.customers !== live.customers || counts.entries !== live.entries) {
    rmSync(tmp, { force: true });
    throw new Error(`backup copy does not match the live notebook (${JSON.stringify(counts)} vs ${JSON.stringify(live)})`);
  }
  renameSync(tmp, file);
  prune(dir, opts.keep ?? 30);
  return { file, bytes: statSync(file).size, ...counts };
}

/** Keep the newest `keep` daily backups. */
function prune(dir: string, keep: number): void {
  const days = readdirSync(dir).filter((f) => NAME.test(f)).sort().reverse();
  for (const f of days.slice(keep)) rmSync(join(dir, f), { force: true });
}

export function listBackups(dir: string): Array<{ file: string; day: string; bytes: number }> {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => NAME.test(f)).sort().reverse()
    .map((f) => ({ file: join(dir, f), day: NAME.exec(f)![1]!, bytes: statSync(join(dir, f)).size }));
}

/**
 * Daily schedule: back up at start if today has no backup yet, then check every hour and back up
 * once per new day. Failures are logged loudly but never stop the app.
 */
export function scheduleBackups(db: DB, dir: string, log: (m: string) => void, keep = 30): () => void {
  const run = () => {
    if (existsSync(join(dir, `khata-${istDate()}.db`))) return;
    try {
      const r = backupNow(db, dir, { keep });
      log(`backup: ${r.file} (${r.customers} customers, ${r.entries} entries, ${Math.round(r.bytes / 1024)} KB)`);
    } catch (e) {
      log(`BACKUP FAILED: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  run();
  const timer = setInterval(run, 60 * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
