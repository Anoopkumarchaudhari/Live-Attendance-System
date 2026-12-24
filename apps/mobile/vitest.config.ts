import { defineConfig } from 'vitest/config';

/** The app's rules, with no phone: every native module is replaced in tests/phone.ts. */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/phone.ts'],
    // The first load of the app's modules is slow on a busy PC.
    testTimeout: 30_000,
  },
});
