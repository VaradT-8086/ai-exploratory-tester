// OWASP Juice Shop in local Docker (Task 3.14):
//   docker run -d --rm --name juice-shop -p 3001:3000 bkimminich/juice-shop:v20.5.0
//   npx tsx src/cli.ts "http://localhost:3001/#/login" --config explorer.juice-shop.config.ts
// Start at /#/login: the login and register forms aren't reachable from / (the account menu's
// "Login" is a button two clicks deep). .github/workflows/juice-shop.yml runs exactly this.
// The storage state holds the two cookies Juice Shop sets when its welcome dialog and cookie
// banner are dismissed, so the crawler, the MCP browser and the generated tests never see them.
import { defineConfig } from './src/index.js';

export default defineConfig({
  baseURL: 'http://localhost:3001',
  scope: { allowedDomains: ['localhost'], maxPages: 30 },
  auth: { storageState: 'examples/juice-shop.storage.json' },
  llm: { maxLlmCalls: 40, maxRpm: 12 },
  // Register and login. The Customer Feedback form has a CAPTCHA and is out of scope; with two
  // forms, signup and login outrank it (contact/other).
  forms: { enabled: true, maxForms: 2 },
  tests: { enabled: true, outDir: 'generated-tests/pending/juice-shop' },
});
