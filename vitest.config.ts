import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Integration tests start bug-zoo and a real browser.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
