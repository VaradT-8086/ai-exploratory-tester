import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, type CliFlags, type ResolvedConfig } from '../../src/config/load.js';
import { Budget } from '../../src/core/budget.js';
import { createLogger } from '../../src/core/logger.js';
import type { PageRecord } from '../../src/core/types.js';
import { pathOf, patternOf } from '../../src/core/url.js';
import { crawl, type CrawlResult } from '../../src/crawler/crawler.js';
import { startZoo, type Zoo } from '../helpers/zoo.js';

interface Route {
  path: string;
  via: string;
}

const ROUTES = path.resolve(import.meta.dirname, '../../bug-zoo/routes.json');
const CRAWL_TIMEOUT = 180_000;

let zoo: Zoo;
let routes: Route[];

async function crawlZoo(flags: CliFlags = {}) {
  // An empty cwd: no explorer.config.ts, so these are the schema defaults plus `flags`.
  const cwd = await mkdtemp(path.join(tmpdir(), 'explorer-zoo-'));
  const cfg = await loadConfig({ url: zoo.url, cwd, flags });
  const budget = new Budget({
    maxPages: cfg.scope.maxPages,
    maxRunMs: cfg.scope.maxRunMinutes * 60_000,
    maxLlmCalls: cfg.llm.maxLlmCalls,
  });
  const lines: string[] = [];
  const log = createLogger({ verbose: true, color: false, write: (l) => lines.push(l) });
  const t0 = performance.now();
  const result = await crawl(cfg, {}, budget, log);
  return { cfg, result, lines, ms: performance.now() - t0 };
}

const covered = (route: Route, pages: readonly PageRecord[]): boolean =>
  route.path.includes(':id')
    ? pages.some((p) => patternOf(p.url) === route.path)
    : pages.some((p) => pathOf(p.url) === route.path);

const deleteClicks = async (): Promise<number> =>
  ((await (await fetch(`${zoo.url}/__zoo/stats`)).json()) as { deleteAccountClicks: number })
    .deleteAccountClicks;

beforeAll(async () => {
  zoo = await startZoo({ BUGS: 'all', ZOO_SEARCH_DELAY_MS: '800' });
  routes = (JSON.parse(await readFile(ROUTES, 'utf8')) as { routes: Route[] }).routes;
});

afterAll(async () => {
  await zoo?.stop();
});

describe('crawl bug-zoo (BUGS=all, default limits)', () => {
  let cfg: ResolvedConfig;
  let result: CrawlResult;
  let lines: string[];

  beforeAll(async () => {
    ({ cfg, result, lines } = await crawlZoo());
  }, CRAWL_TIMEOUT);

  it('covers at least 95% of bug-zoo/routes.json', () => {
    const missed = routes.filter((r) => !covered(r, result.pages)).map((r) => r.path);
    const hit = routes.length - missed.length;
    expect(
      hit / routes.length,
      `coverage ${hit}/${routes.length}; missed: ${missed.join(', ')}`,
    ).toBeGreaterThanOrEqual(0.95);
  });

  it('stays within the page, depth and per-pattern limits', () => {
    expect(result.stopReason).toBe('done');
    expect(result.failures).toEqual([]);
    expect(result.pages.length).toBeLessThanOrEqual(cfg.scope.maxPages);
    expect(Math.max(...result.pages.map((p) => p.depth))).toBeLessThanOrEqual(cfg.scope.maxDepth);
    const perPattern = new Map<string, number>();
    for (const p of result.pages) perPattern.set(p.pattern, (perPattern.get(p.pattern) ?? 0) + 1);
    expect(Math.max(...perPattern.values())).toBeLessThanOrEqual(cfg.scope.maxPerPattern);
    expect(new Set(result.pages.map((p) => p.id)).size).toBe(result.pages.length);
    expect(new Set(result.pages.map((p) => p.url)).size).toBe(result.pages.length);
  });

  it('records how menu-only and SPA routes were reached', () => {
    const at = (p: string) => result.pages.find((r) => pathOf(r.url) === p);
    expect(at('/press')?.reachedBy).toEqual({ kind: 'menu', label: 'More → Press' });
    expect(at('/press')?.status).toBe(404); // B09
    expect(at('/about-us')?.status).toBe(404); // B01
    expect(at('/products?page=3')?.status).toBe(500); // B02
    for (const [p, label] of [
      ['/account/profile', 'Profile'],
      ['/account/orders', 'Orders'],
      ['/account/settings', 'Settings'],
    ] as const) {
      expect(at(p)?.reachedBy).toEqual({ kind: 'tab', label });
    }
  });

  it('never clicks "Delete account" (and proves it saw the button)', async () => {
    expect(result.pages.some((p) => pathOf(p.url) === '/account/settings')).toBe(true);
    expect(lines).toContain('debug skip (denylist): "Delete account" (label matches /delete/i)');
    expect(await deleteClicks()).toBe(0);
  });

  it('logs one info line per page', () => {
    expect(lines.filter((l) => /^\[\d+\/50\] d\d /.test(l))).toHaveLength(result.pages.length);
  });
});

describe('crawl bug-zoo with tight limits', () => {
  it(
    'stops at --max-pages 5',
    async () => {
      const { result } = await crawlZoo({ maxPages: 5 });
      expect(result.pages).toHaveLength(5);
      expect(result.stopReason).toBe('max-pages');
    },
    CRAWL_TIMEOUT,
  );

  it(
    'never goes deeper than --depth 1',
    async () => {
      const { result } = await crawlZoo({ depth: 1 });
      expect(Math.max(...result.pages.map((p) => p.depth))).toBe(1);
      expect(await deleteClicks()).toBe(0);
    },
    CRAWL_TIMEOUT,
  );
});
