import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config/load.js';
import { createLogger } from '../../src/core/logger.js';
import type { PageRecord } from '../../src/core/types.js';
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
  it('crawls with budgets from the config and prints the site map', async () => {
    const cfg = await loadConfig({ url: O, cwd: import.meta.dirname, flags: { maxPages: 7 } });
    const result: CrawlResult = { pages: PAGES, stopReason: 'done', skipped: [], failures: [] };
    const crawl = vi.fn<RunDeps['crawl']>(() => Promise.resolve(result));
    let out = '';
    const lines: string[] = [];
    const code = await run(cfg, createLogger({ write: (l) => lines.push(l) }), {
      stdout: (s) => void (out += s),
      crawl,
    });
    expect(code).toBe(0);
    expect(out).toBe(renderSiteMap(PAGES));
    const budget = crawl.mock.calls[0]?.[2] as { exhausted(): unknown };
    expect(budget.exhausted()).toBeNull();
    expect(lines.at(-1)).toMatch(/^5 pages · stop: done · \d+\.\ds$/);
  });
});
