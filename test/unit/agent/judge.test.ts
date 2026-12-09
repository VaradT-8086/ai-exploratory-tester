import { describe, expect, it } from 'vitest';
import type { Evidence } from '../../../src/agent/evidence.js';
import {
  evidenceText,
  hardRule,
  judgeResult,
  quoteFound,
  toFinding,
} from '../../../src/agent/judge.js';
import { loadPrompt } from '../../../src/agent/prompts.js';
import { LlmError } from '../../../src/core/errors.js';
import type { InputSet } from '../../../src/core/types.js';
import { severityOf } from '../../../src/store/severity.js';
import { FakeProvider } from '../../../src/llm/fake.js';

const form = { url: 'http://localhost:3000/signup' };
const set: InputSet = { name: 'empty password', kind: 'edge', values: { Password: '' } };
const ev = (extra: Partial<Evidence> = {}): Evidence => ({
  url: 'http://localhost:3000/signup',
  status: 201,
  requests: ['[POST] http://localhost:3000/api/signup => [201] Created'],
  failedRequests: [],
  consoleErrors: [],
  snapshotExcerpt: '- status: Welcome, Ada! Your account has been created.',
  ...extra,
});
const judge = (o: Record<string, unknown>) => ({
  text: JSON.stringify({
    verdict: 'expected',
    category: 'ok',
    reason: 'r',
    evidenceQuote: '',
    ...o,
  }),
  usage: { input: 1, output: 1 },
});
const OPTS = { temperature: 0 };

describe('hard rules', () => {
  it('flags a 5xx since the submit and uncaught exceptions, nothing else', () => {
    expect(
      hardRule(ev({ failedRequests: ['[POST] /api/signup => [500] Internal Server Error'] })),
    ).toMatchObject({ quote: '[POST] /api/signup => [500] Internal Server Error' });
    expect(
      hardRule(ev({ consoleErrors: ['[uncaught] TypeError: x at app.js:1:1'] })),
    ).toBeDefined();
    expect(
      hardRule(ev({ failedRequests: ['[POST] /api/signup => [400] Bad Request'] })),
    ).toBeUndefined();
    expect(
      hardRule(ev({ consoleErrors: ['[ERROR] Failed to load resource: 400'] })),
    ).toBeUndefined();
  });

  it('makes a crash without calling the LLM', async () => {
    const llm = new FakeProvider();
    const v = await judgeResult(
      form,
      'Create an account',
      set,
      ev({
        failedRequests: ['[POST] http://localhost:3000/api/signup => [500] Internal Server Error'],
      }),
      llm,
      OPTS,
    );
    expect(v.llm).toBe(false);
    expect(llm.calls).toEqual([]);
    expect(v.result).toMatchObject({
      verdict: 'unexpected',
      category: 'crash',
      set: 'empty password',
    });
    const f = toFinding('Create an account', set, v.result);
    expect(f.title).toBe('Create an account: empty password → crash');
    expect(severityOf(f)).toBe('critical');
  });
});

describe('judgeResult (LLM)', () => {
  it('sends judge.v1 with the evidence, origin-free, and keeps a quoted unexpected verdict', async () => {
    const llm = new FakeProvider().enqueue(
      'judge',
      judge({
        verdict: 'unexpected',
        category: 'accepted-invalid',
        reason: 'An empty password was accepted.',
        evidenceQuote: '  "Welcome, Ada!   Your account has been created."',
      }),
    );
    const v = await judgeResult(form, 'Create an account', set, ev(), llm, OPTS);
    const req = llm.calls[0];
    expect(req).toMatchObject({ purpose: 'judge', promptVersion: 'judge.v1', temperature: 0 });
    expect(req?.system).toBe(loadPrompt('judge.v1'));
    const content = req?.messages[0] && 'content' in req.messages[0] ? req.messages[0].content : '';
    expect(content).toContain('Input set: empty password (edge)');
    expect(content).toContain('- [POST] /api/signup => [201] Created');
    expect(content).toContain('Form page: /signup');
    expect(content).not.toContain('localhost:3000');
    expect(v.result).toMatchObject({ verdict: 'unexpected', category: 'accepted-invalid' });
    const f = toFinding('Create an account', set, v.result);
    expect(f.title).toBe('Create an account: empty password → accepted-invalid');
    expect(severityOf(f)).toBe('major');
    expect(f.evidence).toMatchObject({ set: 'empty password', values: { Password: '' } });
  });

  it('downgrades "unexpected" without a quote, or with one not in the evidence', async () => {
    const llm = new FakeProvider()
      .enqueue(
        'judge',
        judge({ verdict: 'unexpected', category: 'wrong-result', evidenceQuote: '' }),
      )
      .enqueue(
        'judge',
        judge({ verdict: 'unexpected', category: 'crash', evidenceQuote: 'Stack trace at line 9' }),
      );
    const a = await judgeResult(form, 'p', set, ev(), llm, OPTS);
    expect(a).toMatchObject({
      downgraded: 'it has no quote',
      result: { verdict: 'expected', category: 'ok' },
    });
    const b = await judgeResult(form, 'p', set, ev(), llm, OPTS);
    expect(b.downgraded).toBe('its quote is not in the evidence');
    // A quote from the input values doesn't count: only the evidence part is searched.
    expect(quoteFound('"Password": ""', evidenceText(ev(), 'http://localhost:3000'))).toBe(false);
  });

  it('maps unexpected+ok to wrong-result and expected to ok', async () => {
    const llm = new FakeProvider()
      .enqueue(
        'judge',
        judge({ verdict: 'unexpected', category: 'ok', evidenceQuote: 'Welcome, Ada!' }),
      )
      .enqueue('judge', judge({ verdict: 'expected', category: 'accepted-invalid' }));
    expect((await judgeResult(form, 'p', set, ev(), llm, OPTS)).result.category).toBe(
      'wrong-result',
    );
    expect((await judgeResult(form, 'p', set, ev(), llm, OPTS)).result.category).toBe('ok');
  });

  it('retries an invalid reply once, then throws LlmError', async () => {
    const bad = { text: '{"verdict":"maybe"}', usage: { input: 1, output: 1 } };
    const llm = new FakeProvider().enqueue('judge', bad).enqueue('judge', bad);
    await expect(judgeResult(form, 'p', set, ev(), llm, OPTS)).rejects.toThrow(LlmError);
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[1]?.messages).toHaveLength(3);
  });
});
