import { createServer } from 'node:http';
import { createApp } from './app.js';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { startJobs } from './jobs.js';
import { attachRealtime } from './realtime.js';

const applied = await migrate();
if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);

const server = createServer(createApp());
attachRealtime(server);
startJobs();
server.listen(config.port, () => {
  console.log(`Voice Khata on http://localhost:${config.port} (API at /api)`);
});
