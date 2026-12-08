import { describe, expect, it, vi } from 'vitest';
import { Budget } from '../../../src/core/budget.js';
import { BudgetExceeded, ConfigError, LlmError } from '../../../src/core/errors.js';
import { parseRetryAfter } from '../../../src/llm/errors.js';
import { FakeProvider } from '../../../src/llm/fake.js';
import { Meter } from '../../../src/llm/meter.js';
import { costUsd, priceFor } from '../../../src/llm/pricing.js';
import { createProvider } from '../../../src/llm/provider.js';
import { redact } from '../../../src/llm/redact.js';
import { isRetryable, RpmLimiter, withRetry } from '../../../src/llm/retry.js';
import { FAKE_OPENAI_KEY, OTHER_GOOGLE_KEY } from '../../helpers/fake-keys.js';

const REQ = { purpose: 'plan' as const, promptVersion: 'plan.v1', system: 's', messages: [] };

describe('withRetry', () => {
  const opts = (waits: number[]) => ({
    sleep: (ms: number) => {
      waits.push(ms);
      return Promise.resolve();
    },
    random: () => 0,
  });

  it('retries 429/5xx/network errors with exponential backoff, up to 3 tries', async () => {
    const waits: number[] = [];
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new LlmError('rate', 429))
      .mockRejectedValueOnce(new LlmError('network'))
      .mockResolvedValue('ok');
    await expect(withRetry(fn, opts(waits))).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([1000, 2000]);
  });

  it('gives up after 3 tries', async () => {
    const fn = vi.fn(() => Promise.reject(new LlmError('down', 503)));
    await expect(withRetry(fn, opts([]))).rejects.toThrow('down');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('waits the server-given delay, capped at maxWaitMs, plus jitter', async () => {
    const waits: number[] = [];
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new LlmError('slow down', 429, { retryAfterMs: 5000 }))
      .mockRejectedValueOnce(new LlmError('slow down', 429, { retryAfterMs: 90_000 }))
      .mockResolvedValue('ok');
    await withRetry(fn, { ...opts(waits), random: () => 0.5 });
    expect(waits).toEqual([5125, 20_125]);
  });

  it.each([
    ['a 400', new LlmError('bad request', 400)],
    ['a daily quota', new LlmError('quota', 429, { dailyQuota: true })],
    ['a non-LLM error', new TypeError('bug')],
  ])('does not retry %s', async (_, err) => {
    const fn = vi.fn(() => Promise.reject(err));
    await expect(withRetry(fn, opts([]))).rejects.toBe(err);
    expect(fn).toHaveBeenCalledOnce();
    expect(isRetryable(err)).toBe(false);
  });
});

describe('RpmLimiter', () => {
  it('lets maxRpm calls start per 60 s window and queues the rest', async () => {
    let now = 0;
    const slept: number[] = [];
    const limiter = new RpmLimiter(2, {
      now: () => now,
      sleep: (ms) => {
        slept.push(ms);
        now += ms;
        return Promise.resolve();
      },
    });
    const starts: number[] = [];
    await Promise.all([1, 2, 3, 4, 5].map(() => limiter.acquire().then(() => starts.push(now))));
    expect(starts).toEqual([0, 0, 60_000, 60_000, 120_000]);
  });

  it('is a no-op with 0', async () => {
    const sleep = vi.fn();
    const limiter = new RpmLimiter(0, { now: () => 0, sleep });
    for (let i = 0; i < 100; i++) await limiter.acquire();
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe('pricing', () => {
  it('prices a call per 1M tokens', () => {
    expect(costUsd('gemini-3.1-flash-lite', { input: 1_000_000, output: 100_000 })).toBeCloseTo(
      0.4,
    );
    expect(costUsd('unknown-model', { input: 1, output: 1 })).toBeUndefined();
  });

  it('switches gemini-3.8-flash to the 2027 rate on 1 Jan 2027 (UTC)', () => {
    expect(priceFor('gemini-3.8-flash', new Date('2026-12-31T23:59:59Z'))).toEqual({
      in: 0.75,
      out: 3.75,
    });
    expect(priceFor('gemini-3.8-flash', new Date('2027-01-01T00:00:00Z'))).toEqual({
      in: 1.5,
      out: 7.5,
    });
  });
});

describe('Meter', () => {
  const budget = (max: number) => new Budget({ maxPages: 1, maxRunMs: 60_000, maxLlmCalls: max });

  it('counts calls, hits, tokens and cost; hits are free', () => {
    const m = new Meter(budget(10), new Date('2026-12-09'));
    m.record({ input: 2000, output: 1000 }, 'gemini-3.1-flash-lite', false);
    m.record({ input: 2000, output: 1000 }, 'gemini-3.1-flash-lite', true);
    expect(m.usage()).toEqual({
      calls: 1,
      cacheHits: 1,
      inputTokens: 2000,
      outputTokens: 1000,
      estCostUsd: 0.002,
    });
  });

  it('throws BudgetExceeded once maxLlmCalls calls (hits included) were made', () => {
    const m = new Meter(budget(2));
    m.assertBudget();
    m.assertBudget();
    expect(() => m.assertBudget()).toThrow(BudgetExceeded);
  });

  it('warns once for an unpriced model and counts it as $0', () => {
    const warn = vi.fn();
    const m = new Meter(budget(5), new Date(), warn);
    m.record({ input: 10, output: 10 }, 'mystery', false);
    m.record({ input: 10, output: 10 }, 'mystery', false);
    expect(warn).toHaveBeenCalledOnce();
    expect(m.usage().estCostUsd).toBe(0);
  });
});

describe('FakeProvider', () => {
  it('returns queued replies per purpose and records requests', async () => {
    const fake = new FakeProvider()
      .enqueue('plan', { text: '{}', usage: { input: 1, output: 1 } })
      .enqueue('plan', (req) => ({ text: req.promptVersion, usage: { input: 0, output: 0 } }));
    expect((await fake.chat(REQ)).text).toBe('{}');
    expect((await fake.chat(REQ)).text).toBe('plan.v1');
    expect(fake.calls).toHaveLength(2);
  });

  it('fails loudly on an unexpected call', async () => {
    await expect(new FakeProvider().chat({ ...REQ, purpose: 'judge' })).rejects.toThrow(
      'no reply queued for purpose "judge"',
    );
  });
});

describe('createProvider', () => {
  const llm = { provider: 'gemini' as const, apiKeyEnv: 'GEMINI_API_KEY' };

  it('refuses real providers under Vitest', () => {
    expect(() => createProvider(llm, 'm', { VITEST: 'true', GEMINI_API_KEY: 'x' })).toThrow(
      /disabled under Vitest/,
    );
  });

  it('needs the key outside Vitest', () => {
    expect(() => createProvider(llm, 'm', {})).toThrow(ConfigError);
    expect(createProvider(llm, 'm', { GEMINI_API_KEY: 'k' }).name).toBe('gemini');
    expect(
      createProvider(
        { provider: 'openai', apiKeyEnv: 'GEMINI_API_KEY', baseURL: 'https://example.test/v1/' },
        'm',
        { GEMINI_API_KEY: 'k' },
      ).name,
    ).toBe('openai');
  });
});

describe('redact / parseRetryAfter', () => {
  it('removes given secrets and key-shaped strings', () => {
    expect(redact('key=my-secret-value', ['my-secret-value'])).toBe('key=[redacted]');
    // Not passed as secrets: caught by their shape alone.
    const text = `a ${OTHER_GOOGLE_KEY} b ${FAKE_OPENAI_KEY} c`;
    expect(text).toMatch(/AIza[0-9A-Za-z_-]{35}/);
    expect(text).toMatch(/sk-[A-Za-z0-9_-]{20,}/);
    expect(redact(text)).toBe('a [redacted] b [redacted] c');
  });

  it('reads Retry-After seconds and Gemini retryDelay', () => {
    expect(parseRetryAfter('7')).toBe(7000);
    expect(parseRetryAfter('{"retryDelay": "1.5s"}')).toBe(1500);
    expect(parseRetryAfter('Wed, 21 Oct 2026 07:28:00 GMT')).toBeUndefined();
    expect(parseRetryAfter(undefined)).toBeUndefined();
  });
});
