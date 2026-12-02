// Make a backup right now (the app also does this by itself once a day):   npm run backup
import { openDb } from '../src/db.ts';
import { backupNow } from '../src/backup.ts';

const db = openDb(process.env.DATABASE_PATH ?? './khata.db');
const r = backupNow(db, process.env.BACKUP_DIR || './backups', { keep: Number(process.env.BACKUP_KEEP) || 30 });
db.close();
console.log(`Backup saved: ${r.file} (${r.customers} customers, ${r.entries} entries, ${Math.round(r.bytes / 1024)} KB)`);
