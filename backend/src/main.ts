import { createApp } from './app.js';
import { config } from './config.js';
import { migrate } from './db/migrate.js';

const applied = await migrate();
if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);

createApp().listen(config.port, () => {
  console.log(`Voice Khata API on http://localhost:${config.port}/api`);
});
