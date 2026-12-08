// The real, pinned Playwright MCP server, with no LLM: start, list tools, drive a form, read the
// network log, and shut down without leaving a process or files behind.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { McpSession } from '../../src/agent/mcp.js';
import { MODEL_TOOLS } from '../../src/agent/tools.js';
import type { McpCall } from '../../src/core/types.js';
import { startSite, type Site } from '../helpers/site.js';

const DIR = path.resolve(import.meta.dirname, '../fixtures/forms-site');
const TIMEOUT = 60_000;

let site: Site;
beforeAll(async () => {
  site = await startSite(DIR, { '/register': 500 });
});
afterAll(async () => {
  await site?.stop();
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const refOf = (snapshot: string, line: RegExp) =>
  new RegExp(`${line.source}[^\\n]*\\[ref=(e\\d+)\\]`).exec(snapshot)?.[1];

describe('McpSession (real @playwright/mcp, no LLM)', () => {
  it(
    'drives a form and records every call in the action log',
    async () => {
      const warnings: string[] = [];
      const mcp = new McpSession({
        log: { warn: (m) => warnings.push(m), debug: () => undefined },
      });
      const log: McpCall[] = [];
      mcp.actionLog = log;
      // Read after close, so kept outside the try.
      const seen: { pid: number | null; outDir?: string } = { pid: null };
      try {
        expect((await mcp.modelTools()).map((t) => t.name)).toEqual([...MODEL_TOOLS]);
        expect(warnings).toEqual([]);
        seen.pid = mcp.pid;
        seen.outDir = mcp.outputDir;
        expect(seen.pid).toBeGreaterThan(0);

        expect((await mcp.call('browser_navigate', { url: site.url })).ok).toBe(true);
        const snap = await mcp.call('browser_snapshot', {
          filename: '/tmp/should-not-be-written.yml',
        });
        expect(snap.text).toContain('textbox "Full name"');
        expect(log.at(-1)?.args).toEqual({}); // filename stripped

        const target = (re: RegExp) => {
          const ref = refOf(snap.text, re);
          expect(ref, String(re)).toBeDefined();
          return ref ?? '';
        };
        const fill = await mcp.call('browser_fill_form', {
          fields: [
            {
              target: target(/textbox "Full name"/),
              name: 'Full name',
              type: 'textbox',
              value: 'Ada Lovelace',
            },
            {
              target: target(/textbox "Email"/),
              name: 'Email',
              type: 'textbox',
              value: 'ada@example.test',
            },
            {
              target: target(/textbox "Password"/),
              name: 'Password',
              type: 'textbox',
              value: 'correct horse',
            },
            {
              target: target(/checkbox "I accept the terms"/),
              name: 'terms',
              type: 'checkbox',
              value: 'true',
            },
          ],
        });
        expect(fill.ok, fill.text).toBe(true);
        const before = await mcp.call('browser_network_requests', { static: false });
        expect(before.text).not.toContain('/register');

        const click = await mcp.call('browser_click', {
          element: 'Create account button',
          target: target(/button "Create account"/),
        });
        expect(click.ok, click.text).toBe(true);
        const after = await mcp.call('browser_network_requests', { static: false });
        expect(after.text).toMatch(/\[POST\] .*\/register => \[500\]/);

        // Refusals and tool errors come back as ok: false, they don't throw.
        expect(await mcp.call('browser_run_code_unsafe', { code: 'process.exit()' })).toMatchObject(
          {
            ok: false,
            text: 'Error: tool browser_run_code_unsafe is not allowed',
          },
        );
        const bad = await mcp.call('browser_click', { target: 'e9999' });
        expect(bad.ok).toBe(false);
        expect(bad.text).toMatch(/not found/);

        expect(log.map((c) => [c.tool, c.ok])).toEqual([
          ['browser_navigate', true],
          ['browser_snapshot', true],
          ['browser_fill_form', true],
          ['browser_network_requests', true],
          ['browser_click', true],
          ['browser_network_requests', true],
          ['browser_run_code_unsafe', false],
          ['browser_click', false],
        ]);
        for (const c of log) {
          expect(c.summary.length).toBeGreaterThan(0);
          expect(c.summary.length).toBeLessThanOrEqual(200);
          expect(c.ms).toBeGreaterThanOrEqual(0);
        }
        expect(log[4]?.summary).toMatch(/^await page\..*click\(\);$/);
      } finally {
        await mcp.close();
      }
      expect(seen.pid !== null && alive(seen.pid)).toBe(false);
      expect(seen.outDir !== undefined && existsSync(seen.outDir)).toBe(false);
      expect(existsSync('/tmp/should-not-be-written.yml')).toBe(false);
      expect(existsSync(path.join(process.cwd(), '.playwright-mcp'))).toBe(false);
      await expect(mcp.call('browser_snapshot')).rejects.toThrow(/closed/);
    },
    TIMEOUT,
  );

  it(
    'restarts once after the server dies, then gives up',
    async () => {
      const mcp = new McpSession();
      try {
        await mcp.modelTools();
        const kill = async () => {
          const pid = mcp.pid ?? 0;
          process.kill(pid, 'SIGKILL');
          for (let i = 0; i < 50 && mcp.pid === pid; i++)
            await new Promise((r) => setTimeout(r, 50));
        };
        await kill();
        expect((await mcp.call('browser_navigate', { url: site.url })).ok).toBe(true);
        await kill();
        await expect(mcp.call('browser_snapshot')).rejects.toThrow(/crashed twice/);
      } finally {
        await mcp.close();
      }
    },
    TIMEOUT,
  );
});
