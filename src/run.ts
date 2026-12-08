import type { ResolvedConfig } from './config/load.js';
import { Budget } from './core/budget.js';
import type { Logger } from './core/logger.js';
import type { PageRecord } from './core/types.js';
import { pathOf } from './core/url.js';
import { crawl as realCrawl } from './crawler/crawler.js';

export interface RunDeps {
  /** Where the site map goes; stdout by default, so it can be diffed between runs. */
  stdout: (s: string) => void;
  crawl: typeof realCrawl;
}

/**
 * The site map as an indented tree (children under their parent, in visit order). One line per
 * page: path, status and how it was reached. No timings, so two runs can be diffed directly.
 */
export function renderSiteMap(pages: readonly PageRecord[]): string {
  const children = new Map<string, PageRecord[]>();
  const roots: PageRecord[] = [];
  const ids = new Set(pages.map((p) => p.id));
  for (const p of pages) {
    if (p.parentId !== undefined && ids.has(p.parentId)) {
      const list = children.get(p.parentId) ?? [];
      list.push(p);
      children.set(p.parentId, list);
    } else roots.push(p);
  }
  const lines: string[] = [];
  const walk = (p: PageRecord, indent: number): void => {
    const how =
      p.reachedBy.kind === 'start' ? 'start' : `${p.reachedBy.kind} "${p.reachedBy.label}"`;
    lines.push(`${'  '.repeat(indent)}${pathOf(p.url)}  ${p.status}  ${how}`);
    for (const c of children.get(p.id) ?? []) walk(c, indent + 1);
  };
  for (const r of roots) walk(r, 0);
  return lines.length ? `${lines.join('\n')}\n` : '';
}

/**
 * Orchestrator, first version (Task 2.5): crawl within the budgets and print the site map.
 * Checks, the store and the report are wired in Task 2.12. Returns the process exit code.
 */
export async function run(
  cfg: ResolvedConfig,
  log: Logger,
  deps: Partial<RunDeps> = {},
): Promise<number> {
  const stdout = deps.stdout ?? ((s: string) => void process.stdout.write(s));
  const crawl = deps.crawl ?? realCrawl;
  const budget = new Budget({
    maxPages: cfg.scope.maxPages,
    maxRunMs: cfg.scope.maxRunMinutes * 60_000,
    maxLlmCalls: cfg.llm.maxLlmCalls,
  });

  log.info(
    `exploring ${cfg.baseURL} (depth ≤ ${cfg.scope.maxDepth}, ≤ ${cfg.scope.maxPages} pages, ` +
      `≤ ${cfg.scope.maxPerPattern} per pattern)`,
  );
  const t0 = performance.now();
  const result = await crawl(cfg, {}, budget, log);
  const secs = ((performance.now() - t0) / 1000).toFixed(1);

  stdout(renderSiteMap(result.pages));
  for (const f of result.failures) log.warn(`failed: ${pathOf(f.url)}: ${f.message}`);
  log.info(`${result.pages.length} pages · stop: ${result.stopReason} · ${secs}s`);
  return 0;
}
