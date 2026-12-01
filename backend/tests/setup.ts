import { afterAll, beforeAll } from 'vitest';
import { pool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';

beforeAll(async () => {
  // Fresh schema for every test file.
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
});

afterAll(async () => {
  await pool.end();
});
