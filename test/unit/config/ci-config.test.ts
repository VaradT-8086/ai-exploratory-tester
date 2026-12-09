import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ciLlmCap, MAX_CI_LLM_CALLS } from '../../../explorer.ci.config.js';
import { loadConfig } from '../../../src/config/load.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');

describe('explorer.ci.config.ts (explore workflow)', () => {
  it('caps LLM calls at the input, 70 by default, never above 80', () => {
    expect(ciLlmCap(undefined)).toBe(70);
    expect(ciLlmCap('')).toBe(70);
    expect(ciLlmCap('25')).toBe(25);
    expect(ciLlmCap(String(MAX_CI_LLM_CALLS))).toBe(80);
    for (const bad of ['81', '0', '-5', '2.5', 'abc', '1e9'])
      expect(() => ciLlmCap(bad)).toThrow('EXPLORER_MAX_LLM_CALLS must be an integer from 1 to 80');
  });

  it('is the repo config with that cap (loaded the way the CLI loads it)', async () => {
    const cfg = await loadConfig({ cwd: ROOT, configPath: 'explorer.ci.config.ts', env: {} });
    expect(cfg.llm.maxLlmCalls).toBe(70);
    expect(cfg.llm.maxRpm).toBe(12);
    expect(cfg.llm.model).toBe('gemini-3.1-flash-lite');
    expect(cfg.scope.allowedDomains).toEqual(['localhost']);
    expect(cfg.apiKeyPresent).toBe(false); // the CLI then runs without form probing (cli tests)
  });
});
