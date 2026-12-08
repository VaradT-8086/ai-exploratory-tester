import path from 'node:path';
import { cleanAssets } from './checks/evidence.js';
import { createPageChecks, failureFinding } from './checks/index.js';
import { summariseConfig, type ResolvedConfig } from './config/load.js';
import { Budget } from './core/budget.js';
import type { Logger } from './core/logger.js';
import type { PageRecord, RunResult } from './core/types.js';
import { pathOf } from './core/url.js';
import { crawl as realCrawl } from './crawler/crawler.js';
import { RunStore, writeResults } from './store/store.js';

export interface RunDeps {
  /** Where the site map goes; stdout by default, so it can be diffed between runs. */
  stdout: (s: string) => void;
  crawl: typeof realCrawl;
  /** Working directory: the repo-root guard for the assets cleanup and relative paths. */
  cwd: string;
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

/** `3 critical, 6 major, 5 minor` for the summary line (zero counts omitted). */
export function severityCounts(issues: RunResult['issues']): string {
  const parts = (['critical', 'major', 'minor'] as const)
    .map((sev) => [sev, issues.filter((i) => i.severity === sev).length] as const)
    .filter(([, n]) => n > 0)
    .map(([sev, n]) => `${n} ${sev}`);
  return parts.length ? ` (${parts.join(', ')})` : '';
}

/**
 * Orchestrator (Task 2.5, checks and store added in M2): crawl within the budgets with the page
 * checks attached through the crawl hooks, check uncrawled and off-scope links, group the issues
 * and write `results.json`. The HTML report, the exit code by `failOn` and the final summary
 * format come in Task 2.12. Returns the process exit code.
 */
export async function run(
  cfg: ResolvedConfig,
  log: Logger,
  deps: Partial<RunDeps> = {},
): Promise<number> {
  const stdout = deps.stdout ?? ((s: string) => void process.stdout.write(s));
  const crawl = deps.crawl ?? realCrawl;
  const cwd = deps.cwd ?? process.cwd();
  const startedAt = new Date().toISOString();
  const budget = new Budget({
    maxPages: cfg.scope.maxPages,
    maxRunMs: cfg.scope.maxRunMinutes * 60_000,
    maxLlmCalls: cfg.llm.maxLlmCalls,
  });

  // Old screenshots and traces must not leak into this run's report (guarded: see cleanAssets).
  const removed = await cleanAssets(cfg.report.outDir, { cwd });
  if (removed) log.debug(`removed ${removed} old evidence files`);

  log.info(
    `exploring ${cfg.baseURL} (depth ≤ ${cfg.scope.maxDepth}, ≤ ${cfg.scope.maxPages} pages, ` +
      `≤ ${cfg.scope.maxPerPattern} per pattern)`,
  );
  const t0 = performance.now();
  const store = new RunStore();
  const checks = createPageChecks(cfg, log);
  const result = await crawl(
    cfg,
    {
      beforePage: (page, context) => checks.before(page, context),
      afterLoad: (page, record) => checks.afterLoad(page, record),
      onPage: async (page, record) => {
        record.issueIds = store.addIssues(record.id, await checks.after(page, record));
      },
    },
    budget,
    log,
  );

  for (const p of result.pages) store.addPage(p);
  // NF-5: a page that failed is an issue, not a crash.
  for (const f of result.failures) {
    log.warn(`failed: ${pathOf(f.url)}: ${f.message}`);
    store.addIssues(f.pageId, [failureFinding('crawl', f.url, f.message)]);
  }
  const t1 = performance.now();
  for (const { pageId, finding } of await checks.checkLinks(result.skipped, result.pages)) {
    store.addIssues(pageId, [finding]);
  }
  const linkSecs = ((performance.now() - t1) / 1000).toFixed(1);

  const res = store.toResult({
    startedAt,
    finishedAt: new Date().toISOString(),
    baseURL: cfg.baseURL,
    configSummary: summariseConfig(cfg, cwd),
    stopReason: result.stopReason,
  });
  const file = await writeResults(res, cfg.report.outDir);
  const secs = ((performance.now() - t0) / 1000).toFixed(1);

  stdout(renderSiteMap(res.pages));
  const rel = path.relative(cwd, file).split(path.sep).join('/');
  log.info(`links checked in ${linkSecs}s · results: ${rel}`);
  log.info(
    `${res.pages.length} pages · ${res.issues.length} issues${severityCounts(res.issues)} · ` +
      `stop: ${res.stopReason} · ${secs}s`,
  );
  return 0;
}
