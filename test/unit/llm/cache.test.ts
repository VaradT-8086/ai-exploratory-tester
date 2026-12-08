import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../../src/config/load.js';
import { Budget } from '../../../src/core/budget.js';
import { BudgetExceeded, LlmError } from '../../../src/core/errors.js';
import { cachedProvider, cacheKey, canonicalJson, LlmCache } from '../../../src/llm/cache.js';
import { FakeProvider } from '../../../src/llm/fake.js';
import { buildLlm } from '../../../src/llm/index.js';
import { Meter } from '../../../src/llm/meter.js';
import type { ChatRequest } from '../../../src/llm/provider.js';
import { RpmLimiter } from '../../../src/llm/retry.js';
import { FAKE_GOOGLE_KEY } from '../../helpers/fake-keys.js';

const REQ: ChatRequest = {
  purpose: 'plan',
  promptVersion: 'plan.v1',
  system: 'Return JSON.',
  messages: [{ role: 'user', content: 'Form: Name' }],
  tools: [
    { name: 'b', description: '', parameters: {} },
    { name: 'a', description: '', parameters: {} },
  ],
  jsonSchema: { type: 'object' },
  temperature: 0,
};
const ID = { provider: 'gemini', model: 'gemini-3.1-flash-lite' };
const REPLY = { text: '{"ok":true}', usage: { input: 100, output: 20 } };

const tmp = () => mkdtemp(path.join(tmpdir(), 'explorer-cache-'));
const meter = (max = 100) =>
  new Meter(
    new Budget({ maxPages: 1, maxRunMs: 60_000, maxLlmCalls: max }),
    new Date('2026-12-09'),
  );

describe('cacheKey', () => {
  it('is stable across key order and tool order', () => {
    const reordered: ChatRequest = {
      temperature: 0,
      jsonSchema: { type: 'object' },
      tools: [...(REQ.tools ?? [])].reverse(),
      messages: REQ.messages,
      system: REQ.system,
      promptVersion: REQ.promptVersion,
      purpose: 'plan',
    };
    expect(cacheKey(ID, reordered)).toBe(cacheKey(ID, REQ));
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  it.each<[string, Partial<ChatRequest>]>([
    ['prompt version', { promptVersion: 'plan.v2' }],
    ['system prompt', { system: 'Other.' }],
    ['messages', { messages: [{ role: 'user', content: 'Form: Email' }] }],
    ['tools', { tools: [{ name: 'c', description: '', parameters: {} }] }],
    ['JSON schema', { jsonSchema: { type: 'array' } }],
    ['temperature', { temperature: 0.2 }],
  ])('changes with the %s', (_, change) => {
    expect(cacheKey(ID, { ...REQ, ...change })).not.toBe(cacheKey(ID, REQ));
  });

  it('separates providers, models and endpoints', () => {
    const k = cacheKey(ID, REQ);
    expect(cacheKey({ ...ID, model: 'gemini-3.8-flash' }, REQ)).not.toBe(k);
    expect(cacheKey({ ...ID, provider: 'openai' }, REQ)).not.toBe(k);
    expect(
      cacheKey({ ...ID, provider: 'openai', endpoint: 'generativelanguage.googleapis.com' }, REQ),
    ).not.toBe(cacheKey({ ...ID, provider: 'openai' }, REQ));
  });
});

describe('cachedProvider', () => {
  it('calls once, then answers from disk; hits are free but use the call budget', async () => {
    const dir = await tmp();
    const fake = new FakeProvider('gemini-3.1-flash-lite').enqueue('plan', REPLY);
    const m = meter();
    const p = cachedProvider(fake, new LlmCache(dir), m, ID);
    expect(await p.chat(REQ)).toEqual(REPLY);
    expect(await p.chat(REQ)).toEqual(REPLY);
    expect(fake.calls).toHaveLength(1);
    expect(m.usage()).toMatchObject({ calls: 1, cacheHits: 1, inputTokens: 100 });

    const files = await readdir(dir, { recursive: true });
    const key = cacheKey(ID, REQ);
    expect(files).toContain(path.join(key.slice(0, 2), `${key}.json`));
    const stored = JSON.parse(
      await readFile(path.join(dir, key.slice(0, 2), `${key}.json`), 'utf8'),
    ) as { reply: unknown; createdAt: string };
    expect(stored.reply).toEqual(REPLY);
    expect(Date.parse(stored.createdAt)).not.toBeNaN();
  });

  it('a changed prompt version is a miss', async () => {
    const fake = new FakeProvider().enqueue('plan', REPLY).enqueue('plan', REPLY);
    const p = cachedProvider(fake, new LlmCache(await tmp()), meter(), ID);
    await p.chat(REQ);
    await p.chat({ ...REQ, promptVersion: 'plan.v2' });
    expect(fake.calls).toHaveLength(2);
  });

  it('--no-cache skips reads but still writes', async () => {
    const dir = await tmp();
    const fake = new FakeProvider().enqueue('plan', REPLY).enqueue('plan', REPLY);
    const p = cachedProvider(fake, new LlmCache(dir, false), meter(), ID);
    await p.chat(REQ);
    await p.chat(REQ);
    expect(fake.calls).toHaveLength(2);
    expect(await new LlmCache(dir).get(cacheKey(ID, REQ))).toEqual(REPLY);
  });

  it('treats a corrupt or wrong-shaped file as a miss', async () => {
    const dir = await tmp();
    const cache = new LlmCache(dir);
    const key = cacheKey(ID, REQ);
    await cache.set(key, REPLY);
    const file = path.join(dir, key.slice(0, 2), `${key}.json`);
    await writeFile(file, '{not json');
    expect(await cache.get(key)).toBeUndefined();
    await writeFile(file, '{"reply":{"text":"x"}}');
    expect(await cache.get(key)).toBeUndefined();
  });

  it('does not cache failures', async () => {
    const dir = await tmp();
    const fake = new FakeProvider(); // nothing queued: the call throws
    const p = cachedProvider(fake, new LlmCache(dir), meter(), ID);
    await expect(p.chat(REQ)).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });

  it('throws BudgetExceeded before calling once maxLlmCalls is used', async () => {
    const fake = new FakeProvider().enqueue('plan', REPLY);
    const p = cachedProvider(fake, new LlmCache(await tmp()), meter(1), ID);
    await p.chat(REQ);
    await expect(p.chat(REQ)).rejects.toBeInstanceOf(BudgetExceeded);
  });
});

describe('buildLlm', () => {
  async function setup(flags: { smart?: boolean; cache?: boolean } = {}) {
    const cwd = await tmp();
    const cfg = await loadConfig({
      url: 'http://localhost:3000',
      cwd,
      env: { GEMINI_API_KEY: FAKE_GOOGLE_KEY },
      flags,
    });
    const fakes = new Map<string, FakeProvider>();
    const create = (model: string) => {
      const f = new FakeProvider(model);
      fakes.set(model, f);
      return f;
    };
    return { cwd, cfg, fakes, create };
  }

  it('uses the main model for the judge unless --smart', async () => {
    const plain = await setup();
    const llm = buildLlm(plain.cfg.llm, { meter: meter(), cwd: plain.cwd, create: plain.create });
    expect(llm.judge).toBe(llm.main);
    expect([...plain.fakes.keys()]).toEqual(['gemini-3.1-flash-lite']);

    const smart = await setup({ smart: true });
    const s = buildLlm(smart.cfg.llm, { meter: meter(), cwd: smart.cwd, create: smart.create });
    expect(s.judge.model).toBe('gemini-3.8-flash');
  });

  it('retries a 503 through the limiter, caches under cacheDir, and stores no key', async () => {
    const { cfg, cwd, fakes, create } = await setup();
    const acquire = vi.fn(() => Promise.resolve());
    const llm = buildLlm(cfg.llm, {
      meter: meter(),
      cwd,
      create,
      limiter: { acquire } as unknown as RpmLimiter,
      sleep: () => Promise.resolve(),
    });
    const fake = fakes.get('gemini-3.1-flash-lite');
    fake?.enqueue('plan', () => {
      throw new LlmError('busy', 503);
    });
    fake?.enqueue('plan', REPLY);
    expect(await llm.main.chat(REQ)).toEqual(REPLY);
    expect(acquire).toHaveBeenCalledTimes(2); // one slot per attempt
    expect(await llm.main.chat(REQ)).toEqual(REPLY); // from cache
    expect(fake?.calls).toHaveLength(2);

    const dir = path.join(cwd, '.explorer-cache');
    const files = (await readdir(dir, { recursive: true })).filter((f) => f.endsWith('.json'));
    expect(files).toHaveLength(1);
    const text = await readFile(path.join(dir, files[0] ?? ''), 'utf8');
    expect(text).not.toContain(FAKE_GOOGLE_KEY);
    expect(text).not.toMatch(/AIza|sk-/);
    expect(files[0]).not.toContain(FAKE_GOOGLE_KEY);
  });
});
