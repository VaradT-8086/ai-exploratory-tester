// Config for the explore workflow (.github/workflows/explore.yml): the repo config with a hard cap
// on LLM calls. EXPLORER_MAX_LLM_CALLS comes from the workflow input (default 70, which covers
// one cold bug-zoo run of about 63-65 requests); anything above 80 or not a positive number is
// refused, so a typo in the input can't spend a day's free-tier quota.
import base from './explorer.config.js';
import { defineConfig } from './src/index.js';

export const MAX_CI_LLM_CALLS = 80;

export function ciLlmCap(raw: string | undefined): number {
  const n = raw === undefined || raw === '' ? 70 : Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_CI_LLM_CALLS)
    throw new Error(`EXPLORER_MAX_LLM_CALLS must be an integer from 1 to ${MAX_CI_LLM_CALLS}`);
  return n;
}

export default defineConfig({
  ...base,
  llm: { ...base.llm, maxLlmCalls: ciLlmCap(process.env.EXPLORER_MAX_LLM_CALLS) },
});
