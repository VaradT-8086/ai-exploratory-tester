// Task 3.9: the whole run with form probing on bug-zoo's contact form: real crawl, real Playwright
// MCP, scripted FakeProvider behind the real cache and meter. No real LLM is ever called.
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/load.js';
import { createLogger } from '../../src/core/logger.js';
import type { RunResult } from '../../src/core/types.js';
import { buildLlm, FakeProvider, type ChatReply, type ChatRequest } from '../../src/llm/index.js';
import { run } from '../../src/run.js';
import { startZoo, type Zoo } from '../helpers/zoo.js';

const TIMEOUT = 180_000;
const u = { input: 100, output: 20 };
const userText = (req: ChatRequest) =>
  req.messages.map((m) => ('content' in m ? m.content : '')).join('\n');
const refOf = (req: ChatRequest, re: RegExp) =>
  new RegExp(`${re.source}[^\\n]*\\[ref=(\\w+)\\]`).exec(userText(req))?.[1] ?? 'missing';

/** Scripted replies for one cold run on /contact (B07 on: the textboxes have no names). */
function script(): FakeProvider {
  const llm = new FakeProvider('gemini-3.1-flash-lite');
  llm.enqueue('plan', {
    text: JSON.stringify({
      purpose: 'Send a message to the shop',
      flow: null,
      sets: [
        {
          name: 'valid message',
          kind: 'realistic',
          values: { 'Your name': 'Ada', 'Your email': 'ada@example.com', Message: 'Hello there' },
        },
        { name: 'emoji in message', kind: 'edge', values: { Message: 'Great shop 😀' } },
        { name: 'empty message', kind: 'edge', values: { Message: '' } },
      ],
    }),
    usage: u,
  });
  llm.enqueue('act', (req): ChatReply => {
    const boxes = [...userText(req).matchAll(/textbox \[ref=(\w+)\]/g)].map((m) => m[1]);
    const names = ['Your name', 'Your email', 'Message'];
    const values = ['Ada', 'ada@example.com', 'Hello there'];
    return {
      toolCalls: [
        {
          id: 'c1',
          name: 'browser_fill_form',
          args: {
            fields: names.map((name, i) => ({
              target: boxes[i],
              name,
              type: 'textbox',
              value: values[i],
            })),
          },
        },
      ],
      usage: u,
    };
  });
  llm.enqueue('act', (req) => ({
    toolCalls: [
      {
        id: 'c2',
        name: 'browser_click',
        args: { element: 'Send message button', target: refOf(req, /button "Send message"/) },
      },
    ],
    usage: u,
  }));
  llm.enqueue('act', { text: 'DONE: the page thanked Ada', usage: u });
  // Judges: realistic and "empty message" (the emoji set is a hard-rule crash: no call).
  llm.enqueue('judge', {
    text: JSON.stringify({
      verdict: 'expected',
      category: 'ok',
      reason: 'The message was accepted.',
      evidenceQuote: 'Thanks, Ada.',
    }),
    usage: u,
  });
  llm.enqueue('judge', {
    text: JSON.stringify({
      verdict: 'expected',
      category: 'ok',
      reason: 'The empty message was rejected with a validation message.',
      evidenceQuote: 'Please fix the highlighted fields.',
    }),
    usage: u,
  });
  return llm;
}

let zoo: Zoo;
let cwd: string;
beforeAll(async () => {
  zoo = await startZoo({ BUGS: 'all' });
  cwd = await mkdtemp(path.join(tmpdir(), 'explorer-probe-'));
  // Only /contact: one page, one form.
  await writeFile(
    path.join(cwd, 'explorer.config.mjs'),
    "export default { scope: { include: ['^/contact$'], maxPages: 1 } };\n",
  );
});
afterAll(async () => {
  await zoo?.stop();
});

async function runOnce(llm: FakeProvider) {
  const cfg = await loadConfig({
    url: `${zoo.url}/contact`,
    cwd,
    configPath: path.join(cwd, 'explorer.config.mjs'),
  });
  const lines: string[] = [];
  const code = await run(cfg, createLogger({ write: (l) => lines.push(l) }), {
    stdout: () => undefined,
    cwd,
    llm: (meter) => buildLlm(cfg.llm, { meter, cwd, create: () => llm }),
  });
  const results = JSON.parse(
    await readFile(path.join(cfg.report.outDir, 'results.json'), 'utf8'),
  ) as RunResult;
  return { code, results, lines, outDir: cfg.report.outDir };
}

describe('form probing on bug-zoo /contact (FakeProvider + real MCP)', () => {
  it(
    'plans, acts, replays and judges; the second run is served from the cache',
    async () => {
      const llm = script();
      const { code, results, outDir } = await runOnce(llm);
      expect(llm.pending('plan') + llm.pending('act') + llm.pending('judge')).toBe(0);
      expect(llm.calls.map((c) => c.purpose)).toEqual([
        'plan',
        'act',
        'act',
        'act',
        'judge',
        'judge',
      ]);

      expect(results.forms).toHaveLength(1);
      const form = results.forms[0];
      expect(form?.purpose).toBe('Send a message to the shop');
      expect(form?.actionLog.map((c) => c.tool)).toEqual([
        'browser_navigate',
        'browser_snapshot',
        'browser_fill_form',
        'browser_click',
      ]);
      expect(form?.actionLog[3]?.code).toEqual([
        "await page.getByRole('button', { name: 'Send message' }).click();",
      ]);
      expect(form?.results.map((r) => [r.set, r.verdict, r.category])).toEqual([
        ['valid message', 'expected', 'ok'],
        ['emoji in message', 'unexpected', 'crash'],
        ['empty message', 'expected', 'ok'],
      ]);
      expect(form?.results[1]?.evidence.failedRequests).toEqual([
        expect.stringMatching(/^\[POST\] .*\/api\/contact => \[500\]/),
      ]);
      expect(form?.results[1]?.evidence.snapshotExcerpt).toMatch(/RangeError: Cannot encode/);

      const issue = results.issues.find((i) => i.type === 'form-unexpected');
      expect(issue).toMatchObject({
        title: 'Send a message to the shop: emoji in message → crash',
        severity: 'critical',
      });
      expect(issue?.screenshot).toMatch(/^assets\/form-.*\.png$/);
      expect(existsSync(path.join(outDir, issue?.screenshot ?? 'x'))).toBe(true);
      expect(results.issues.filter((i) => i.type === 'llm-error')).toEqual([]);
      expect(results.llm).toMatchObject({ calls: 6, cacheHits: 0, inputTokens: 600 });
      expect(code).toBe(1); // a critical issue at the default failOn

      const html = await readFile(path.join(outDir, 'index.html'), 'utf8');
      expect(html).toContain('emoji in message');
      expect(html).toContain('6 calls · 0 cache hits');

      // Run 2, same zoo and port: byte-identical requests, so every call is a cache hit and the
      // empty FakeProvider is never asked (it would throw).
      const empty = new FakeProvider('gemini-3.1-flash-lite');
      const second = await runOnce(empty);
      expect(empty.calls).toEqual([]);
      expect(second.results.llm).toMatchObject({ calls: 0, cacheHits: 6 });
      expect(second.results.forms[0]?.results.map((r) => r.verdict)).toEqual([
        'expected',
        'unexpected',
        'expected',
      ]);
    },
    TIMEOUT,
  );
});
