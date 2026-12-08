// One-off, by hand only (never in CI): checks the model IDs and both adapters against the real
// Gemini API. Prints model, tokens and time only; never the key.
//   npx tsx scripts/llm-smoke.ts
// Requests: 2 models.get + 4 generateContent (3 on gemini-3.1-flash-lite, 1 on gemini-3.8-flash).
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import { toLlmError } from '../src/llm/errors.js';
import { GeminiProvider } from '../src/llm/gemini.js';
import { OpenAIProvider } from '../src/llm/openai.js';
import type { ChatRequest, LlmProvider } from '../src/llm/provider.js';

dotenv.config({ quiet: true });
const apiKey = process.env.GEMINI_API_KEY?.trim();
if (!apiKey) {
  console.error('GEMINI_API_KEY is not set.');
  process.exit(2);
}
const MODELS = ['gemini-3.1-flash-lite', 'gemini-3.8-flash'];
const COMPAT = 'https://generativelanguage.googleapis.com/v1beta/openai/';
let failed = false;

const ai = new GoogleGenAI({ apiKey });
for (const model of MODELS) {
  try {
    const m = await ai.models.get({ model });
    console.log(
      `models.get ${model}: ok (${m.name ?? '?'}, input limit ${m.inputTokenLimit ?? '?'})`,
    );
  } catch (err) {
    failed = true;
    console.log(`models.get ${model}: FAILED ${toLlmError(err, 'gemini', [apiKey]).message}`);
  }
}

const jsonReq: ChatRequest = {
  purpose: 'plan',
  promptVersion: 'smoke',
  system: 'Reply with JSON only.',
  messages: [{ role: 'user', content: 'Give a realistic first name for a signup form test.' }],
  jsonSchema: {
    type: 'object',
    properties: { name: { type: 'string' } },
    required: ['name'],
  },
  temperature: 0,
};
const toolReq: ChatRequest = {
  purpose: 'act',
  promptVersion: 'smoke',
  system: 'You control a browser through tools. Use a tool; do not answer in text.',
  messages: [{ role: 'user', content: 'Open http://localhost:3000/contact.' }],
  tools: [
    {
      name: 'browser_navigate',
      description: 'Navigate to a URL',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'The URL to navigate to' } },
        required: ['url'],
      },
    },
  ],
  temperature: 0,
};

async function call(
  label: string,
  p: LlmProvider,
  req: ChatRequest,
  check: (r: string) => boolean,
) {
  const t0 = performance.now();
  try {
    const r = await p.chat(req);
    const ms = Math.round(performance.now() - t0);
    const shape = r.toolCalls
      ? `tool ${r.toolCalls.map((c) => `${c.name}(${Object.keys(c.args).join(',')})`).join(' ')}`
      : `text ${JSON.stringify(Object.keys(JSON.parse(r.text ?? '{}') as object))}`;
    const ok = check(shape);
    if (!ok) failed = true;
    console.log(
      `${ok ? 'ok    ' : 'WRONG '} ${label} [${p.model}] ${shape} · in ${r.usage.input} out ${r.usage.output} · ${ms} ms`,
    );
  } catch (err) {
    failed = true;
    console.log(`FAILED ${label} [${p.model}] ${toLlmError(err, label, [apiKey]).message}`);
  }
}

const lite = 'gemini-3.1-flash-lite';
await call('gemini native JSON', new GeminiProvider(lite, { apiKey }), jsonReq, (s) =>
  s.includes('"name"'),
);
const compat = new OpenAIProvider(lite, { apiKey, baseURL: COMPAT });
await call('openai-compat JSON', compat, jsonReq, (s) => s.includes('"name"'));
await call('openai-compat tool', compat, toolReq, (s) =>
  s.startsWith('tool browser_navigate(url)'),
);
await call('gemini native JSON', new GeminiProvider('gemini-3.8-flash', { apiKey }), jsonReq, (s) =>
  s.includes('"name"'),
);
process.exit(failed ? 1 : 0);
