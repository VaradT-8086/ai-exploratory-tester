import { describe, expect, it } from 'vitest';
import { Budget } from '../../../src/core/budget.js';

function clock(start = 1000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}

describe('Budget', () => {
  it('is not exhausted when nothing has been used', () => {
    const c = clock();
    const b = new Budget({ maxPages: 2, maxRunMs: 1000, maxLlmCalls: 2, now: c.now });
    expect(b.exhausted()).toBeNull();
    expect(b.pages).toBe(0);
    expect(b.llmCalls).toBe(0);
  });

  it('reports max-pages once the page count reaches the limit', () => {
    const c = clock();
    const b = new Budget({ maxPages: 2, maxRunMs: 1000, maxLlmCalls: 10, now: c.now });
    b.tickPage();
    expect(b.exhausted()).toBeNull();
    b.tickPage();
    expect(b.pages).toBe(2);
    expect(b.exhausted()).toBe('max-pages');
  });

  it('reports max-llm-calls once the call count reaches the limit', () => {
    const c = clock();
    const b = new Budget({ maxPages: 10, maxRunMs: 1000, maxLlmCalls: 1, now: c.now });
    b.tickLlm();
    expect(b.llmCalls).toBe(1);
    expect(b.exhausted()).toBe('max-llm-calls');
  });

  it('reports max-time at the deadline', () => {
    const c = clock();
    const b = new Budget({ maxPages: 10, maxRunMs: 500, maxLlmCalls: 10, now: c.now });
    c.advance(499);
    expect(b.exhausted()).toBeNull();
    c.advance(1);
    expect(b.exhausted()).toBe('max-time');
  });

  it('checks time before pages before LLM calls when several are exhausted', () => {
    const c = clock();
    const b = new Budget({ maxPages: 1, maxRunMs: 100, maxLlmCalls: 1, now: c.now });
    b.tickPage();
    b.tickLlm();
    expect(b.exhausted()).toBe('max-pages');
    c.advance(100);
    expect(b.exhausted()).toBe('max-time');

    const b2 = new Budget({ maxPages: 1, maxRunMs: 100, maxLlmCalls: 1, now: c.now });
    b2.tickLlm();
    expect(b2.exhausted()).toBe('max-llm-calls');
    b2.tickPage();
    expect(b2.exhausted()).toBe('max-pages');
  });

  it('reports remaining time and clamps it at zero', () => {
    const c = clock();
    const b = new Budget({ maxPages: 10, maxRunMs: 1000, maxLlmCalls: 10, now: c.now });
    expect(b.remainingMs()).toBe(1000);
    c.advance(400);
    expect(b.remainingMs()).toBe(600);
    c.advance(5000);
    expect(b.remainingMs()).toBe(0);
  });

  it('uses performance.now() when no clock is given', () => {
    const b = new Budget({ maxPages: 10, maxRunMs: 60_000, maxLlmCalls: 10 });
    expect(b.exhausted()).toBeNull();
    expect(b.remainingMs()).toBeGreaterThan(59_000);
  });
});
