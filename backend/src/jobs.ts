/**
 * Background jobs, run by a simple in-process scheduler.
 *
 * To be safe with more than one server, each run takes a Postgres advisory lock
 * (pg_try_advisory_lock): if another server holds it, this one skips the run.
 *
 * Retention (storage stays small, see README "Storage"):
 *  - Voice clips never attached to an entry (recorded, then not confirmed) are
 *    deleted after 1 day.
 *  - Voice clips and bill photos are proof while money is owed. Once the
 *    customer's balance is fully settled, proof older than RETENTION_DAYS is
 *    deleted. The entry itself (the money record) is kept forever.
 */
import { pool } from './db/pool.js';

export const RETENTION_DAYS = Number(process.env.MEDIA_RETENTION_DAYS ?? 90);
const LOCK_ID = 727_001;

export async function runRetention(): Promise<{ orphans: number; settled: number } | null> {
  const client = await pool.connect();
  try {
    const { rows: [lock] } = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_ID]);
    if (!lock.ok) return null;
    try {
      const orphans = await client.query(
        `DELETE FROM media m WHERE m.created_at < now() - interval '1 day'
           AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.voice_media_id = m.id OR e.photo_media_id = m.id)`,
      );
      const settled = await client.query(
        `DELETE FROM media m USING entries e, customers c
         WHERE (e.voice_media_id = m.id OR e.photo_media_id = m.id)
           AND c.id = e.customer_id AND c.balance_paise <= 0
           AND e.occurred_at < now() - make_interval(days => $1)`,
        [RETENTION_DAYS],
      );
      const result = { orphans: orphans.rowCount ?? 0, settled: settled.rowCount ?? 0 };
      await client.query(
        `INSERT INTO job_runs (name, last_run_at, last_result) VALUES ('retention', now(), $1)
         ON CONFLICT (name) DO UPDATE SET last_run_at = now(), last_result = $1`,
        [JSON.stringify(result)],
      );
      return result;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]);
    }
  } finally {
    client.release();
  }
}

export function startJobs() {
  const every = 6 * 60 * 60 * 1000; // four times a day is plenty
  const run = () => runRetention().catch((e) => console.error('retention job failed', e));
  setTimeout(run, 30_000).unref();
  setInterval(run, every).unref();
}
