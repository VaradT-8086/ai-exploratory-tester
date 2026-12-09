import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { McpSession } from '../../src/agent/mcp.js';
import { createPageChecks } from '../../src/checks/index.js';
import { Budget } from '../../src/core/budget.js';
import { createLogger } from '../../src/core/logger.js';
import { hostBlockArgs } from '../../src/core/netguard.js';
import { crawl } from '../../src/crawler/crawler.js';
import { runSpec } from '../../src/flows/verify.js';
import { startSite, type Site } from '../helpers/site.js';

// Every "off-site" host here is other.localhost, which Chromium resolves to this machine, so
// nothing leaves it: without the guard the fixture server sees the request, with it, it doesn't.
const DIR = path.resolve(import.meta.dirname, '../fixtures/netguard');
const ROOT = path.resolve(import.meta.dirname, '../..');
let site: Site;

beforeAll(async () => {
  site = await startSite(DIR, {}, { '/go-away': 'http://other.localhost:{port}/landing' });
});
afterAll(async () => {
  await site?.stop();
});

const otherHostHits = (from: number) =>
  site.requests.slice(from).filter((r) => r.startsWith('other.localhost '));

async function crawlSite(allowedDomains: string[]) {
  const outDir = await mkdtemp(path.join(tmpdir(), 'explorer-netguard-'));
  const lines: string[] = [];
  const log = createLogger({ verbose: true, color: false, write: (l) => lines.push(l) });
  const cfg = {
    baseURL: `${site.url}/`,
    scope: {
      allowedDomains,
      includeRe: [/^\//],
      excludeRe: [],
      maxDepth: 1,
      maxPages: 5,
      maxPerPattern: 5,
    },
    safety: { denyRe: [/delete/i], iHavePermission: false },
    auth: {},
    checks: { slowPageMs: 3000, axeTags: ['wcag2a', 'wcag2aa', 'wcag21aa'], ignoreConsole: [] },
    report: { outDir },
  };
  const checks = createPageChecks(cfg, log);
  const findings: string[] = [];
  const from = site.requests.length;
  const result = await crawl(
    cfg,
    {
      beforePage: (page, context) => checks.before(page, context),
      afterLoad: (page, record) => checks.afterLoad(page, record),
      onPage: async (page, record) => {
        for (const f of await checks.after(page, record))
          findings.push(`${new URL(record.url).pathname} ${f.type}: ${f.title}`);
      },
    },
    new Budget({ maxPages: 5, maxRunMs: 60_000, maxLlmCalls: 0 }),
    log,
  );
  return { result, findings, lines, hits: otherHostHits(from) };
}

describe('network guard: crawler (real Chromium)', () => {
  it('blocks a redirect, an image and a fetch to another host, logs them and reports no issue', async () => {
    const { result, findings, lines, hits } = await crawlSite(['localhost']);
    expect(hits).toEqual([]); // the other host was never reached
    expect(result.failures).toEqual([]); // the blocked redirect is not a crawl failure
    const other = `http://other.localhost:${new URL(site.url).port}`;
    expect(result.blocked.map((b) => [b.resourceType, b.url, b.reason]).sort()).toEqual([
      ['document', `${other}/landing`, 'blocked by scope'],
      ['fetch', `${other}/api/track`, 'blocked by scope'],
      ['image', `${other}/pixel.png`, 'blocked by scope'],
    ]);
    expect(lines).toContain(`warn blocked by scope: /go-away led to ${other}`);
    // No api-failure, console-error or page-exception for any of them.
    expect(
      findings.filter((f) => /other\.localhost|api-failure|console-error|page-exception/.test(f)),
    ).toEqual([]);
  });

  it('changes nothing when an allowed domain is not local (only possible with --i-have-permission)', async () => {
    const { result, hits } = await crawlSite(['localhost', 'other.localhost']);
    expect(result.blocked).toEqual([]);
    expect(hits).toEqual(
      expect.arrayContaining(['other.localhost /pixel.png', 'other.localhost /api/track']),
    );
  });
});

describe('network guard: Playwright MCP (real @playwright/mcp, no LLM)', () => {
  const navigate = async (browserArgs: string[]) => {
    const mcp = new McpSession({ browserArgs });
    const from = site.requests.length;
    try {
      const nav = await mcp.call('browser_navigate', { url: `${site.url}/go-away` });
      return { nav, hits: otherHostHits(from) };
    } finally {
      await mcp.close();
    }
  };

  it('passes the host rule to the MCP browser: the off-site redirect is blocked', async () => {
    const { nav, hits } = await navigate(hostBlockArgs(['localhost']));
    expect(hits).toEqual([]);
    expect(nav.text).toContain('ERR_NAME_NOT_RESOLVED');
  }, 60_000);

  it('control: without the args, the same redirect reaches the other host', async () => {
    const { hits } = await navigate([]);
    expect(hits).toContain('other.localhost /landing');
  }, 60_000);
});

describe('network guard: generated-test runs (real Playwright)', () => {
  it('the generated-tests config blocks the off-site redirect for a local base URL', async () => {
    const spec = `import { test, expect } from '@playwright/test';
test('off-site redirect', async ({ page }) => {
  const err = await page.goto('/go-away').then(() => 'loaded', (e: Error) => e.message);
  expect(err).toContain('ERR_NAME_NOT_RESOLVED');
});
`;
    const from = site.requests.length;
    const run = await runSpec(spec, 'netguard', { baseURL: site.url, cwd: ROOT });
    expect(run.error).toBeUndefined();
    expect(run.tests.map((t) => t.ok)).toEqual([true]);
    expect(site.requests.slice(from)).toContain('localhost /go-away');
    expect(otherHostHits(from)).toEqual([]);
  }, 120_000);
});
