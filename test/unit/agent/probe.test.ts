import { describe, expect, it } from 'vitest';
import { probeForms } from '../../../src/agent/probe.js';
import { Budget } from '../../../src/core/budget.js';
import { BudgetExceeded, LlmError, McpError } from '../../../src/core/errors.js';
import { createLogger } from '../../../src/core/logger.js';
import type { FormRecord } from '../../../src/core/types.js';
import { FakeProvider } from '../../../src/llm/fake.js';
import { RunStore } from '../../../src/store/store.js';
import { FakeMcp, mcpFixture } from '../../helpers/fake-mcp.js';

const formAt = (id: string, p: string): FormRecord => ({
  id,
  pageId: `page-${id}`,
  url: `http://localhost:3000${p}`,
  fields: [{ label: 'Your name', role: 'textbox', required: true }],
  actionLog: [],
  results: [],
});
const CFG = {
  maxFormSets: 3,
  maxAgentSteps: 4,
  temperature: 0,
  scope: { allowedDomains: ['localhost'], includeRe: [/^\//], excludeRe: [] },
  denyRe: [/delete/i],
  outDir: '/nonexistent-report-dir',
};
const log = createLogger({ write: () => undefined });
const budget = () => new Budget({ maxPages: 50, maxRunMs: 600_000, maxLlmCalls: 150 });
const mcp = () =>
  new FakeMcp({
    browser_navigate: () => 'ok',
    browser_snapshot: () => mcpFixture('snapshot-contact.txt'),
    browser_fill_form: () => 'ok',
  });
const store = (...forms: FormRecord[]) => {
  const s = new RunStore();
  for (const f of forms) s.addForm(f);
  return s;
};
const plan = {
  text: JSON.stringify({
    purpose: 'Contact',
    flow: null,
    sets: [{ name: 'ok', kind: 'realistic', values: { 'Your name': 'Ada' } }],
  }),
  usage: { input: 1, output: 1 },
};

describe('probeForms failure handling', () => {
  it('turns an invalid plan into one llm-error issue and goes on to the next form', async () => {
    const bad = { text: 'nope', usage: { input: 1, output: 1 } };
    const llm = new FakeProvider()
      .enqueue('plan', bad)
      .enqueue('plan', bad)
      .enqueue('plan', plan)
      .enqueue('act', { text: 'DONE: filled nothing', usage: { input: 1, output: 1 } });
    const s = store(formAt('a', '/contact'), formAt('b', '/other'));
    const sum = await probeForms(s, mcp(), { main: llm, judge: llm }, CFG, budget(), log);
    expect(sum).toMatchObject({ probed: 1, errors: 2 });
    expect(sum.stop).toBeUndefined();
    const errs = s.issues.filter((i) => i.type === 'llm-error');
    expect(errs.map((i) => i.title)).toEqual([
      'Form probing failed: /contact',
      'Form probing failed: /other',
    ]);
    expect(errs[0]?.message).toMatch(/invalid after one retry/);
    // Form b: planned, but the agent never submitted → an error result, no edge sets.
    const b = s.forms[1];
    expect(b?.purpose).toBe('Contact');
    expect(b?.results.map((r) => [r.set, r.verdict])).toEqual([['ok', 'error']]);
    expect(b?.results[0]?.reason).toMatch(/did not submit/);
    expect(b?.actionLog.map((c) => c.tool)).toEqual(['browser_navigate', 'browser_snapshot']);
  });

  it('stops on BudgetExceeded without an issue', async () => {
    const llm = new FakeProvider().enqueue('plan', () => {
      throw new BudgetExceeded('max-llm-calls');
    });
    const s = store(formAt('a', '/contact'), formAt('b', '/other'));
    const sum = await probeForms(s, mcp(), { main: llm, judge: llm }, CFG, budget(), log);
    expect(sum.stop).toBe('max-llm-calls');
    expect(s.issues).toEqual([]);
    expect(llm.calls).toHaveLength(1);
  });

  it('stops on an exhausted daily quota with a single llm-error issue', async () => {
    const llm = new FakeProvider().enqueue('plan', () => {
      throw new LlmError('gemini 429: quota PerDay exceeded', 429, { dailyQuota: true });
    });
    const s = store(formAt('a', '/contact'), formAt('b', '/other'));
    const sum = await probeForms(s, mcp(), { main: llm, judge: llm }, CFG, budget(), log);
    expect(sum.stop).toBe('quota');
    expect(s.issues.map((i) => [i.type, i.title])).toEqual([['llm-error', 'Form probing stopped']]);
  });

  it('marks this and the remaining forms when the MCP server is gone for good', async () => {
    const dead = new FakeMcp({
      browser_navigate: () => {
        throw new McpError('the MCP server crashed twice; giving up for this run');
      },
    });
    const s = store(formAt('a', '/contact'), formAt('b', '/other'));
    const sum = await probeForms(
      s,
      dead,
      { main: new FakeProvider(), judge: new FakeProvider() },
      CFG,
      budget(),
      log,
    );
    expect(sum).toMatchObject({ stop: 'mcp', errors: 2 });
    // The same message on both forms: grouped into one issue on both pages (CHK-7).
    expect(s.issues).toHaveLength(1);
    expect(s.issues[0]).toMatchObject({
      type: 'llm-error',
      occurrences: 2,
      pageIds: ['page-a', 'page-b'],
    });
  });

  it('does nothing after Ctrl-C or past the time budget', async () => {
    const ac = new AbortController();
    ac.abort();
    const s = store(formAt('a', '/contact'));
    const llm = new FakeProvider();
    expect(
      await probeForms(s, mcp(), { main: llm, judge: llm }, CFG, budget(), log, ac.signal),
    ).toMatchObject({
      stop: 'interrupted',
      probed: 0,
    });
    const late = new Budget({ maxPages: 1, maxRunMs: 0, maxLlmCalls: 1 });
    expect(await probeForms(s, mcp(), { main: llm, judge: llm }, CFG, late, log)).toMatchObject({
      stop: 'max-time',
    });
    expect(llm.calls).toEqual([]);
  });
});
