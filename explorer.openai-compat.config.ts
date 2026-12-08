// The OpenAI adapter pointed at Gemini's OpenAI-compatible endpoint, with the same model as the
// default config. Used for the task 3.10 adapter comparison: same model, two adapters.
//   npx explorer http://localhost:3000 --config explorer.openai-compat.config.ts
import { defineConfig } from './src/index.js';

export default defineConfig({
  baseURL: 'http://localhost:3000',
  llm: {
    provider: 'openai',
    model: 'gemini-3.1-flash-lite',
    smartJudgeModel: 'gemini-3.8-flash',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    apiKeyEnv: 'GEMINI_API_KEY',
    maxRpm: 12, // shares the Gemini free-tier quota (15 RPM)
  },
});
