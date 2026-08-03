import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    // Testcontainers pulls and boots a real postgres:16 on first run.
    testTimeout: 60_000,
    hookTimeout: 240_000,
    // The isolation test asserts on a shared database. Parallel files would race on
    // the same fixtures and produce failures that look like RLS bugs but are not.
    fileParallelism: false,
  },
});
