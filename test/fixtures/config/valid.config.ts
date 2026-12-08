import { defineConfig } from '../../../src/index.js';

export default defineConfig({
  baseURL: 'http://localhost:4000',
  scope: { maxDepth: 4, maxPages: 20, exclude: ['^/private'] },
  llm: { maxLlmCalls: 50 },
  forms: { enabled: false },
  report: { failOn: 'major', outDir: 'out/report' },
});
