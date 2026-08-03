import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The punch state machine is deliberately DOM-free so it can be tested without
    // jsdom — the §9 guarantees are all about ordering and timing, not rendering.
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
