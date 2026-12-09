// Playwright config for generated tests (GEN-3). Run a folder of reviewed specs against an app:
//   EXPLORER_BASE_URL=http://localhost:3000 EXPLORER_TEST_DIR=./pending/bug-zoo \
//     npx playwright test --config generated-tests/playwright.config.ts
import { defineConfig } from '@playwright/test';
import { hostBlockArgs } from '../src/core/netguard.js';

const storageState = process.env.EXPLORER_STORAGE_STATE;
const baseURL = process.env.EXPLORER_BASE_URL ?? 'http://localhost:3000';
// A local app: the browser may reach only local hosts (redirects and sub-resources included).
const args = hostBlockArgs([new URL(baseURL).hostname]);

export default defineConfig({
  testDir: process.env.EXPLORER_TEST_DIR ?? './pending',
  outputDir: process.env.EXPLORER_OUTPUT_DIR ?? '../test-results/generated',
  // Generated tests share the app's server-side state (carts, users): run them one at a time.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: 'list',
  use: {
    baseURL,
    browserName: 'chromium',
    ...(args.length ? { launchOptions: { args } } : {}),
    viewport: { width: 1280, height: 800 },
    ...(storageState ? { storageState } : {}),
  },
});
