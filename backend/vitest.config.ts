import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://khata:khata@localhost:5432/khata_test',
      JWT_SECRET: 'test-secret',
      NODE_ENV: 'test',
    },
    setupFiles: ['tests/setup.ts'],
    fileParallelism: false,
    testTimeout: 20000,
  },
});
