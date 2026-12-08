import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config/load.js';
import { createLogger } from '../../src/core/logger.js';
import { ConfigError } from '../../src/core/errors.js';
import type { PageRecord, RunResult } from '../../src/core/types.js';
import type { CrawlResult } from '../../src/crawler/crawler.js';
import { renderSiteMap, run, type RunDeps } from '../../src/run.js';

const O = 'http://localhost:3000';
const page = (
  id: string,
  path: string,
  depth: number,
  extra: Partial<PageRecord> = {},
): PageRecord => ({
  id,
  url: `${O}${path}`,
  pattern: path,
  title: path,
  depth,
  reachedBy: { kind: 'link', label: path.slice(1) },
  status: 200,
  loadMs: 123,
  formIds: [],
  issueIds: [],
  ...extra,
});

const PAGES = [
  page('r', '/', 0, { reachedBy: { kind: 'start', label: 'start' } }),
  page('a', '/products', 1, { parentId: 'r' }),
  page('b', '/press', 1, {
    parentId: 'r',
    status: 404,
    reachedBy: { kind: 'menu', label: 'More → Press' },
  }),
  page('c', '/products?page=2', 2, { parentId: 'a' }),
  page('d', '/account/orders', 2, { parentId: 'b', reachedBy: { kind: 'tab', label: 'Orders' } }),
];

describe('renderSiteMap', () => {
  it('indents children under their parent in visit order, without timings', () => {
    expect(renderSiteMap(PAGES)).toBe(
      [
        '/  200  start',
        '  /products  200  link "products"',
        '    /products?page=2  200  link "products?page=2"',
        '  /press  404  menu "More → Press"',
        '    /account/orders  200  tab "Orders"',
        '',
      ].join('\n'),
    );
  });

  it('treats a page with an unknown parent as a root', () => {
    expect(renderSiteMap([page('x', '/x', 2, { parentId: 'gone' })])).toBe('/x  200  link "x"\n');
  });

  it('is empty for no pages', () => {
    expect(renderSiteMap([])).toBe('');
  });
});

describe('run', () => {
  /** A config whose report goes to a fresh temp dir (also the cwd). */
  async function setup(flags: Record<string, unknown> = {}) {
    const cwd = await mkdtemp(path.join(tmpdir(), 'explorer-run-'));
    const cfg = await loadConfig({ url: O, cwd, flags: { maxPages: 7, out: 'report', ...flags } });
    const lines: string[] = [];
    const log = createLogger({ write: (l) => lines.push(l) });
    return { cwd, cfg, lines, log };
  }
  const stubCrawl = (result: CrawlResult) =>
    vi.fn<RunDeps['crawl']>(() => Promise.resolve(structuredClone(result)));

  it('crawls with budgets and hooks, prints the site map and writes results.json', async () => {
    const { cwd, cfg, lines, log } = await setup();
    const crawl = stubCrawl({ pages: PAGES, stopReason: 'done', skipped: [], failures: [] });
    let out = '';
    const code = await run(cfg, log, { stdout: (s) => void (out += s), crawl, cwd });
    expect(code).toBe(0);
    expect(out).toBe(renderSiteMap(PAGES));
    const budget = crawl.mock.calls[0]?.[2] as { exhausted(): unknown };
    expect(budget.exhausted()).toBeNull();
    const hooks = crawl.mock.calls[0]?.[1];
    expect(Object.keys(hooks ?? {}).sort()).toEqual(['afterLoad', 'beforePage', 'onPage']);

    const results = JSON.parse(
      await readFile(path.join(cwd, 'report', 'results.json'), 'utf8'),
    ) as RunResult;
    expect(results).toMatchObject({ version: 1, baseURL: O, stopReason: 'done', issues: [] });
    expect(results.pages.map((p) => p.id)).toEqual(['r', 'a', 'b', 'c', 'd']);
    expect(results.configSummary).toMatchObject({ report: { outDir: 'report' } });
    expect(lines).toContain('links checked in 0.0s · results: report/results.json');
    expect(lines.at(-1)).toMatch(/^5 pages · 0 issues · stop: done · \d+\.\ds$/);
  });

  it('turns crawl failures and broken uncrawled links into issues', async () => {
    const { cwd, cfg, lines, log } = await setup();
    const crawl = stubCrawl({
      pages: PAGES,
      stopReason: 'max-pages',
      // Nothing listens on port 9, so this link is broken (connection refused).
      skipped: [{ url: 'http://127.0.0.1:9/products/7', reason: 'pattern-cap', parentId: 'a' }],
      failures: [
        { pageId: 'c', url: `${O}/products?page=2`, message: 'Timeout 30000ms exceeded.' },
      ],
    });
    await run(cfg, log, { stdout: () => undefined, crawl, cwd });
    const results = JSON.parse(
      await readFile(path.join(cwd, 'report', 'results.json'), 'utf8'),
    ) as RunResult;
    expect(results.issues.map((i) => [i.type, i.severity, i.pageIds])).toEqual([
      ['page-exception', 'critical', ['c']],
      ['broken-link', 'major', ['a']],
    ]);
    expect(results.issues[0]?.message).toBe('crawl failed: Timeout 30000ms exceeded.');
    expect(results.pages.find((p) => p.id === 'a')?.issueIds).toEqual([results.issues[1]?.id]);
    expect(lines.at(-1)).toMatch(/^5 pages · 2 issues \(1 critical, 1 major\) · stop: max-pages/);
  });

  it('cleans only old *.png / *.zip evidence before the crawl', async () => {
    const { cwd, cfg, log } = await setup();
    const assets = path.join(cwd, 'report', 'assets');
    await mkdir(assets, { recursive: true });
    for (const f of ['old.png', 'old.zip', 'keep.txt']) await writeFile(path.join(assets, f), 'x');
    const crawl = stubCrawl({ pages: [], stopReason: 'done', skipped: [], failures: [] });
    await run(cfg, log, { stdout: () => undefined, crawl, cwd });
    expect(await readdir(assets)).toEqual(['keep.txt']);
  });

  it('refuses an outDir that is the repo root, before crawling', async () => {
    const { cwd, cfg, log } = await setup({ out: '.' });
    const crawl = stubCrawl({ pages: [], stopReason: 'done', skipped: [], failures: [] });
    await expect(run(cfg, log, { stdout: () => undefined, crawl, cwd })).rejects.toThrow(
      ConfigError,
    );
    expect(crawl).not.toHaveBeenCalled();
  });
});
