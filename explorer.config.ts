import { defineConfig } from './src/index.js';

export default defineConfig({
  baseURL: 'http://localhost:3000',
  scope: {
    allowedDomains: ['localhost'],
    include: ['^/'],
    exclude: ['^/admin', 'logout'],
    maxDepth: 3,
    maxPages: 50,
    maxPerPattern: 5,
    maxRunMinutes: 10,
  },
  auth: { storageState: undefined },
  safety: {
    denylist: ['delete', 'remove', 'log ?out', 'sign ?out', 'pay now', 'cancel', 'unsubscribe'],
  },
  checks: {
    slowPageMs: 3000,
    axeTags: ['wcag2a', 'wcag2aa', 'wcag21aa'],
    ignoreConsole: ['favicon.ico'],
  },
  llm: {
    provider: 'gemini',
    model: 'gemini-3.1-flash-lite',
    smartJudgeModel: 'gemini-3.8-flash',
    temperature: 0,
    maxLlmCalls: 150,
    maxAgentSteps: 15,
    maxFormSets: 7,
    cacheDir: '.explorer-cache',
    maxRpm: 12, // gemini-3.1-flash-lite free tier is 15 RPM
  },
  forms: { enabled: true, maxForms: 10 },
  tests: {
    enabled: true,
    outDir: 'generated-tests/pending',
    flows: ['signup', 'login', 'search', 'add-to-cart', 'checkout'],
  },
  report: { outDir: 'report', failOn: 'critical' },
});
