import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config/load.js';
import { createLogger } from '../../src/core/logger.js';
import { ConfigError } from '../../src/core/errors.js';
import type { PageRecord, RunResult, Severity } from '../../src/core/types.js';
import type { CrawlResult } from '../../src/crawler/crawler.js';
import {
  failOnExitCode,
  INTERRUPTED_EXIT,
  renderSiteMap,
  run,
  summaryLine,
  type RunDeps,
} from '../../src/run.js';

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

  it('shows hash-route pages with their #/ route, not as plain /', () => {
    const spa = [
      page('h', '/#/login', 0, { reachedBy: { kind: 'start', label: 'start' } }),
      page('i', '/#/register', 1, { parentId: 'h', reachedBy: { kind: 'link', label: 'Join' } }),
      page('j', '/#top', 1, { parentId: 'h', reachedBy: { kind: 'link', label: 'Top' } }),
    ];
    expect(renderSiteMap(spa)).toBe(
      ['/#/login  200  start', '  /#/register  200  link "Join"', '  /  200  link "Top"', ''].join(
        '\n',
      ),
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

  it('crawls with budgets and hooks, writes results.json and index.html, then summarises', async () => {
    const { cwd, cfg, lines, log } = await setup();
    const crawl = stubCrawl({
      pages: PAGES,
      stopReason: 'done',
      skipped: [],
      blocked: [],
      failures: [],
    });
    let out = '';
    const code = await run(cfg, log, { stdout: (s) => void (out += s), crawl, cwd });
    expect(code).toBe(0);
    expect(out).toBe(`${renderSiteMap(PAGES)}5 pages · 0 issues · report/index.html\n`);
    const html = await readFile(path.join(cwd, 'report', 'index.html'), 'utf8');
    expect(html).toContain('<h2>Site map <small>5 pages</small>');
    const budget = crawl.mock.calls[0]?.[2] as { exhausted(): unknown };
    expect(budget.exhausted()).toBeNull();
    const hooks = crawl.mock.calls[0]?.[1];
    expect(Object.keys(hooks ?? {}).sort()).toEqual([
      'afterLoad',
      'beforePage',
      'onForm',
      'onPage',
    ]);

    const results = JSON.parse(
      await readFile(path.join(cwd, 'report', 'results.json'), 'utf8'),
    ) as RunResult;
    expect(results).toMatchObject({ version: 1, baseURL: O, stopReason: 'done', issues: [] });
    expect(results.pages.map((p) => p.id)).toEqual(['r', 'a', 'b', 'c', 'd']);
    expect(results.configSummary).toMatchObject({ report: { outDir: 'report' } });
    expect(lines.at(-2)).toMatch(
      /^stop: done · [\d.]+s \(crawl [\d.]+s, links [\d.]+s, report [\d.]+s\) · results: report\/results\.json$/,
    );
    expect(lines.at(-1)).toBe('fail-on critical: 0 issues at or above → exit 0');
  });

  it('attaches no form hook with --no-forms', async () => {
    const { cwd, cfg, log } = await setup({ forms: false });
    const crawl = stubCrawl({
      pages: PAGES,
      stopReason: 'done',
      skipped: [],
      blocked: [],
      failures: [],
    });
    await run(cfg, log, { stdout: () => undefined, crawl, cwd });
    expect(Object.keys(crawl.mock.calls[0]?.[1] ?? {})).not.toContain('onForm');
  });

  it('turns crawl failures and broken uncrawled links into issues', async () => {
    const { cwd, cfg, lines, log } = await setup();
    const crawl = stubCrawl({
      pages: PAGES,
      stopReason: 'max-pages',
      // Nothing listens on port 9, so this link is broken (connection refused).
      skipped: [{ url: 'http://127.0.0.1:9/products/7', reason: 'pattern-cap', parentId: 'a' }],
      blocked: [],
      failures: [
        { pageId: 'c', url: `${O}/products?page=2`, message: 'Timeout 30000ms exceeded.' },
      ],
    });
    let out = '';
    const code = await run(cfg, log, { stdout: (s) => void (out += s), crawl, cwd });
    expect(code).toBe(1); // a critical issue with the default failOn
    const results = JSON.parse(
      await readFile(path.join(cwd, 'report', 'results.json'), 'utf8'),
    ) as RunResult;
    expect(results.issues.map((i) => [i.type, i.severity, i.pageIds])).toEqual([
      ['page-exception', 'critical', ['c']],
      ['broken-link', 'major', ['a']],
    ]);
    expect(results.issues[0]?.message).toBe('crawl failed: Timeout 30000ms exceeded.');
    expect(results.pages.find((p) => p.id === 'a')?.issueIds).toEqual([results.issues[1]?.id]);
    expect(out.trimEnd().split('\n').at(-1)).toBe(
      '5 pages · 2 issues (1 critical, 1 major) · report/index.html',
    );
    expect(lines.at(-2)).toMatch(/^stop: max-pages · /);
    expect(lines.at(-1)).toBe('fail-on critical: 1 issue at or above → exit 1');
  });

  it('cleans only old *.png / *.zip evidence before the crawl', async () => {
    const { cwd, cfg, log } = await setup();
    const assets = path.join(cwd, 'report', 'assets');
    await mkdir(assets, { recursive: true });
    for (const f of ['old.png', 'old.zip', 'keep.txt']) await writeFile(path.join(assets, f), 'x');
    const crawl = stubCrawl({
      pages: [],
      stopReason: 'done',
      skipped: [],
      blocked: [],
      failures: [],
    });
    await run(cfg, log, { stdout: () => undefined, crawl, cwd });
    expect(await readdir(assets)).toEqual(['keep.txt']);
  });

  it('refuses an outDir that is the repo root, before crawling', async () => {
    const { cwd, cfg, log } = await setup({ out: '.' });
    const crawl = stubCrawl({
      pages: [],
      stopReason: 'done',
      skipped: [],
      blocked: [],
      failures: [],
    });
    await expect(run(cfg, log, { stdout: () => undefined, crawl, cwd })).rejects.toThrow(
      ConfigError,
    );
    expect(crawl).not.toHaveBeenCalled();
  });
});

describe('failOnExitCode', () => {
  const issues = (...sevs: Severity[]) => sevs.map((severity) => ({ severity }));
  it.each([
    ['critical', ['minor', 'major'], 0],
    ['critical', ['minor', 'critical'], 1],
    ['major', ['minor'], 0],
    ['major', ['major'], 1],
    ['major', ['critical'], 1],
    ['minor', ['minor'], 1],
    ['minor', [], 0],
    ['none', ['critical', 'major', 'minor'], 0],
  ] as const)('failOn %s with %j → %i', (failOn, sevs, code) => {
    expect(failOnExitCode(issues(...sevs), failOn)).toBe(code);
  });
});

describe('summaryLine', () => {
  it('counts pages and issues by severity, omitting zero counts', () => {
    const i = (severity: Severity) => ({ severity }) as RunResult['issues'][number];
    expect(summaryLine(50, [i('critical'), i('minor'), i('minor')], 'report/index.html')).toBe(
      '50 pages · 3 issues (1 critical, 2 minor) · report/index.html',
    );
    expect(summaryLine(1, [], 'out/index.html')).toBe('1 page · 0 issues · out/index.html');
  });
});

describe('run: failOn and Ctrl-C', () => {
  async function setup(flags: Record<string, unknown> = {}) {
    const cwd = await mkdtemp(path.join(tmpdir(), 'explorer-run-'));
    const cfg = await loadConfig({ url: O, cwd, flags: { out: 'report', ...flags } });
    const lines: string[] = [];
    const log = createLogger({ write: (l) => lines.push(l) });
    return { cwd, cfg, lines, log };
  }
  const failing: CrawlResult = {
    pages: PAGES,
    stopReason: 'done',
    skipped: [],
    blocked: [],
    failures: [{ pageId: 'c', url: `${O}/products?page=2`, message: 'boom' }],
  };

  it('exits 0 with --fail-on none even with critical issues', async () => {
    const { cwd, cfg, log } = await setup({ failOn: 'none' });
    const crawl = vi.fn<RunDeps['crawl']>(() => Promise.resolve(structuredClone(failing)));
    expect(await run(cfg, log, { stdout: () => undefined, crawl, cwd })).toBe(0);
  });

  it('on the first SIGINT finishes, skips links, writes partial results and returns 130', async () => {
    const { cwd, cfg, lines, log } = await setup();
    const signals = new EventEmitter();
    const exit = vi.fn();
    let seen: AbortSignal | undefined;
    const crawl = vi.fn<RunDeps['crawl']>((_c, _h, _b, _l, opts) => {
      seen = opts?.signal;
      signals.emit('SIGINT');
      expect(seen?.aborted).toBe(true);
      // The real crawler stops as 'interrupted'; the run must say so either way.
      return Promise.resolve({
        pages: PAGES.slice(0, 2),
        stopReason: 'done',
        // Would be a broken link if it were checked.
        skipped: [{ url: 'http://127.0.0.1:9/x', reason: 'pattern-cap', parentId: 'a' }],
        blocked: [],
        failures: [],
      });
    });
    let out = '';
    const code = await run(cfg, log, {
      stdout: (s) => void (out += s),
      crawl,
      cwd,
      signals,
      exit,
    });
    expect(code).toBe(INTERRUPTED_EXIT);
    expect(exit).not.toHaveBeenCalled();
    const results = JSON.parse(
      await readFile(path.join(cwd, 'report', 'results.json'), 'utf8'),
    ) as RunResult;
    expect(results.stopReason).toBe('interrupted');
    expect(results.pages).toHaveLength(2);
    expect(results.issues).toEqual([]);
    expect(await readFile(path.join(cwd, 'report', 'index.html'), 'utf8')).toContain(
      'stop: interrupted',
    );
    expect(out.trimEnd().split('\n').at(-1)).toBe('2 pages · 0 issues · report/index.html');
    expect(lines.some((l) => l.includes('Ctrl-C again to quit now'))).toBe(true);
    expect(lines).toContain('interrupted: skipping the link check');
    expect(signals.listenerCount('SIGINT')).toBe(0);
  });

  it('quits on the second SIGINT', async () => {
    const { cwd, cfg, log } = await setup();
    const signals = new EventEmitter();
    const exit = vi.fn();
    const crawl = vi.fn<RunDeps['crawl']>(() => {
      signals.emit('SIGINT');
      signals.emit('SIGINT');
      return Promise.resolve({
        pages: [],
        stopReason: 'done',
        skipped: [],
        blocked: [],
        failures: [],
      });
    });
    await run(cfg, log, { stdout: () => undefined, crawl, cwd, signals, exit });
    expect(exit).toHaveBeenCalledExactlyOnceWith(INTERRUPTED_EXIT);
  });

  it('removes the SIGINT handler when the run throws', async () => {
    const { cwd, cfg, log } = await setup({ out: '.' });
    const signals = new EventEmitter();
    const crawl = vi.fn<RunDeps['crawl']>();
    await expect(
      run(cfg, log, { stdout: () => undefined, crawl, cwd, signals }),
    ).rejects.toBeInstanceOf(ConfigError);
    expect(signals.listenerCount('SIGINT')).toBe(0);
  });
});
