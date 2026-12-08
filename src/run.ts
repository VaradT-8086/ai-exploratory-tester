import { detectForms, FormQueue } from './agent/forms.js';
import path from 'node:path';
import { cleanAssets } from './checks/evidence.js';
import { createPageChecks, failureFinding } from './checks/index.js';
import { summariseConfig, type ResolvedConfig } from './config/load.js';
import type { FAIL_ON } from './config/schema.js';
import { Budget } from './core/budget.js';
import type { Logger } from './core/logger.js';
import type { Issue, PageRecord, RunResult } from './core/types.js';
import { pathOf } from './core/url.js';
import { crawl as realCrawl } from './crawler/crawler.js';
import { buildReport } from './report/build.js';
import { pageTree, type TreeNode } from './report/tree.js';
import { SEVERITY_RANK } from './store/severity.js';
import { RunStore, writeResults } from './store/store.js';

type FailOn = (typeof FAIL_ON)[number];

export interface RunDeps {
  /** Where the site map and the summary line go; stdout by default. */
  stdout: (s: string) => void;
  crawl: typeof realCrawl;
  /** Working directory: the repo-root guard for the assets cleanup and relative paths. */
  cwd: string;
  /** Source of SIGINT; `process` by default. */
  signals: Pick<NodeJS.EventEmitter, 'on' | 'off'>;
  /** Immediate exit on a second Ctrl-C; `process.exit` by default. */
  exit: (code: number) => void;
}

/** Exit code of a run stopped by Ctrl-C (the shell convention, 128 + SIGINT). */
export const INTERRUPTED_EXIT = 130;

/** CI-2: 1 if any issue is at or above `failOn`, else 0 (always 0 for `none`). */
export function failOnExitCode(issues: readonly Pick<Issue, 'severity'>[], failOn: FailOn): 0 | 1 {
  if (failOn === 'none') return 0;
  const limit = SEVERITY_RANK[failOn];
  return issues.some((i) => SEVERITY_RANK[i.severity] <= limit) ? 1 : 0;
}

/** The last line of a run: `50 pages · 14 issues (3 critical, 6 major, 5 minor) · report/index.html`. */
export function summaryLine(pages: number, issues: RunResult['issues'], html: string): string {
  return `${pages} page${pages === 1 ? '' : 's'} · ${issues.length} issue${issues.length === 1 ? '' : 's'}${severityCounts(issues)} · ${html}`;
}

/**
 * The site map as an indented tree (children under their parent, in visit order). One line per
 * page: path, status and how it was reached. No timings, so two runs can be diffed directly.
 */
export function renderSiteMap(pages: readonly PageRecord[]): string {
  const lines: string[] = [];
  const walk = (n: TreeNode, indent: number): void => {
    const p = n.page;
    const how =
      p.reachedBy.kind === 'start' ? 'start' : `${p.reachedBy.kind} "${p.reachedBy.label}"`;
    lines.push(`${'  '.repeat(indent)}${pathOf(p.url)}  ${p.status}  ${how}`);
    for (const c of n.children) walk(c, indent + 1);
  };
  for (const r of pageTree(pages)) walk(r, 0);
  return lines.length ? `${lines.join('\n')}\n` : '';
}

/** `file` relative to `cwd` with forward slashes when it is inside cwd; otherwise as given. */
export function displayPath(file: string, cwd: string): string {
  const rel = path.relative(cwd, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel)
    ? rel.split(path.sep).join('/')
    : file;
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
 * Orchestrator v1 (M-04): crawl within the budgets with the page checks attached through the
 * crawl hooks → check uncrawled and off-scope links → `results.json` → `index.html` (built from
 * that file) → site map and summary on stdout. Returns the exit code: 0/1 by `failOn`, or 130
 * after Ctrl-C (partial results are still written). Config errors and fatal errors are thrown
 * for the CLI to map to 2 and 3.
 */
export async function run(
  cfg: ResolvedConfig,
  log: Logger,
  deps: Partial<RunDeps> = {},
): Promise<number> {
  const stdout = deps.stdout ?? ((s: string) => void process.stdout.write(s));
  const crawl = deps.crawl ?? realCrawl;
  const cwd = deps.cwd ?? process.cwd();
  const signals = deps.signals ?? process;
  const exit = deps.exit ?? ((code: number) => process.exit(code));

  // First Ctrl-C: finish the current page, skip the rest, still write the results and report.
  // Second Ctrl-C: quit now (Playwright's exit hook kills the browser).
  const interrupt = new AbortController();
  const onSigint = (): void => {
    if (!interrupt.signal.aborted) {
      log.warn(
        'interrupted: finishing the current page, then writing partial results ' +
          '(Ctrl-C again to quit now)',
      );
      interrupt.abort();
    } else {
      log.warn('interrupted twice: quitting without results');
      exit(INTERRUPTED_EXIT);
    }
  };
  signals.on('SIGINT', onSigint);
  try {
    return await pipeline(cfg, log, { stdout, crawl, cwd }, interrupt.signal);
  } finally {
    signals.off('SIGINT', onSigint);
  }
}

async function pipeline(
  cfg: ResolvedConfig,
  log: Logger,
  { stdout, crawl, cwd }: Pick<RunDeps, 'stdout' | 'crawl' | 'cwd'>,
  signal: AbortSignal,
): Promise<number> {
  // 1. init
  const startedAt = new Date().toISOString();
  const budget = new Budget({
    maxPages: cfg.scope.maxPages,
    maxRunMs: cfg.scope.maxRunMinutes * 60_000,
    maxLlmCalls: cfg.llm.maxLlmCalls,
  });
  // Old screenshots and traces must not leak into this run's report (guarded: see cleanAssets).
  const removed = await cleanAssets(cfg.report.outDir, { cwd });
  if (removed) log.debug(`removed ${removed} old evidence files`);

  // 2. crawl, with the checks attached through the hooks
  log.info(
    `exploring ${cfg.baseURL} (depth ≤ ${cfg.scope.maxDepth}, ≤ ${cfg.scope.maxPages} pages, ` +
      `≤ ${cfg.scope.maxPerPattern} per pattern)`,
  );
  const t0 = performance.now();
  const store = new RunStore();
  const checks = createPageChecks(cfg, log);
  const formQueue = new FormQueue();
  const formOpts = { denyRe: cfg.safety.denyRe, flows: cfg.tests.flows };
  const result = await crawl(
    cfg,
    {
      beforePage: (page, context) => checks.before(page, context),
      afterLoad: (page, record) => checks.afterLoad(page, record),
      onPage: async (page, record) => {
        record.issueIds = store.addIssues(record.id, await checks.after(page, record));
      },
      ...(cfg.forms.enabled && {
        onForm: async (page, record) => {
          try {
            const found = await detectForms(page, record, formOpts, (reason, f) =>
              log.debug(
                `form skipped on ${pathOf(record.url)} (${f.submit ?? 'no submit'}): ${reason}`,
              ),
            );
            if (formQueue.add(found)) log.debug(`forms: ${formQueue.size} found so far`);
          } catch (err) {
            log.warn(`form detection failed on ${pathOf(record.url)}: ${(err as Error).message}`);
          }
        },
      }),
    },
    budget,
    log,
    { signal },
  );
  for (const p of result.pages) store.addPage(p);
  // NF-5: a page that failed is an issue, not a crash.
  for (const f of result.failures) {
    log.warn(`failed: ${pathOf(f.url)}: ${f.message}`);
    store.addIssues(f.pageId, [failureFinding('crawl', f.url, f.message)]);
  }
  const t1 = performance.now();

  // 3. links that were found but not crawled (skipped after Ctrl-C)
  if (signal.aborted) log.info('interrupted: skipping the link check');
  else {
    for (const { pageId, finding } of await checks.checkLinks(result.skipped, result.pages)) {
      store.addIssues(pageId, [finding]);
    }
  }
  const t2 = performance.now();

  // 4. forms and flows
  if (cfg.forms.enabled) {
    const selected = formQueue.selected(cfg.forms.maxForms);
    for (const f of selected) store.addForm(f.record);
    log.info(
      `forms: ${formQueue.size} found, ${selected.length} queued` +
        (selected.length ? ` (${selected.map((f) => f.kind).join(', ')})` : ''),
    );
    log.info('form probing and test generation are not built yet (tasks 3.5–3.9)');
  }

  // 5. persist
  const res = store.toResult({
    startedAt,
    finishedAt: new Date().toISOString(),
    baseURL: cfg.baseURL,
    configSummary: summariseConfig(cfg, cwd),
    stopReason: signal.aborted ? 'interrupted' : result.stopReason,
  });
  const resultsFile = await writeResults(res, cfg.report.outDir);

  // 6. report, from the file just written (the same path as `explorer report`)
  const html = await buildReport(resultsFile, cfg.report.outDir, { cwd });
  const t3 = performance.now();

  // 7. summary and exit code
  const secs = (a: number, b: number): string => ((b - a) / 1000).toFixed(1);
  stdout(renderSiteMap(res.pages));
  log.info(
    `stop: ${res.stopReason} · ${secs(t0, t3)}s (crawl ${secs(t0, t1)}s, links ${secs(t1, t2)}s, ` +
      `report ${secs(t2, t3)}s) · results: ${displayPath(resultsFile, cwd)}`,
  );
  let code: number;
  if (signal.aborted) {
    code = INTERRUPTED_EXIT;
    log.warn(`interrupted: partial results for ${res.pages.length} pages → exit ${code}`);
  } else {
    const failOn = cfg.report.failOn;
    code = failOnExitCode(res.issues, failOn);
    const n =
      failOn === 'none'
        ? 0
        : res.issues.filter((i) => SEVERITY_RANK[i.severity] <= SEVERITY_RANK[failOn]).length;
    log.info(`fail-on ${failOn}: ${n} issue${n === 1 ? '' : 's'} at or above → exit ${code}`);
  }
  stdout(`${summaryLine(res.pages.length, res.issues, displayPath(html, cwd))}\n`);
  return code;
}
