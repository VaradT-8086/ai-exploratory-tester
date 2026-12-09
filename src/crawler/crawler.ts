import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type { Budget } from '../core/budget.js';
import { shortHash } from '../core/hash.js';
import type { Logger } from '../core/logger.js';
import { BLOCKED_ERROR, BLOCKED_LABEL, hostBlockArgs, isBlockedRequest } from '../core/netguard.js';
import type { BlockedRequest, PageRecord, RunResult } from '../core/types.js';
import {
  inScope,
  isLocalTarget,
  normalise,
  pathOf,
  patternOf,
  type ScopeRules,
} from '../core/url.js';
import { denyReason } from './denylist.js';
import { discover } from './discover.js';
import { exploreInteractions, guard, settle } from './interact.js';
import { CrawlQueue, dedupeKey, type QueueItem, type Skipped } from './queue.js';
import { fetchRobots, isDisallowed } from './robots.js';

/** The part of the resolved config the crawler reads. */
export interface CrawlConfig {
  baseURL: string;
  scope: ScopeRules & { maxDepth: number; maxPages: number; maxPerPattern: number };
  safety: { denyRe: readonly RegExp[] };
  auth: { storageState?: string | undefined };
}

/**
 * Extension points, so checks (M2) and form detection (Phase 3) can run without the crawler
 * importing them. Each hook runs inside the page's fault boundary.
 */
export interface CrawlHooks {
  /** Before `goto`: attach listeners and start tracing. */
  beforePage?(page: Page, context: BrowserContext, item: QueueItem): Promise<void> | void;
  /**
   * Right after the first load settles, before any interaction re-loads the page: read the
   * navigation timing (may update `record.loadMs`) and run one-shot page checks such as axe.
   */
  afterLoad?(page: Page, record: PageRecord): Promise<void> | void;
  /** After discovery and interactions: run checks and capture evidence. */
  onPage?(page: Page, record: PageRecord): Promise<void> | void;
  /** After load: detect forms (Phase 3). */
  onForm?(page: Page, record: PageRecord): Promise<void> | void;
}

/** A page visit that failed; M2 turns these into `page-exception` issues. */
export interface PageFailure {
  pageId: string;
  url: string;
  message: string;
}

export interface CrawlResult {
  /** Visited pages, in visit order. */
  pages: PageRecord[];
  stopReason: RunResult['stopReason'];
  /** In-scope URLs found but not queued because of a limit. */
  skipped: readonly Skipped[];
  failures: PageFailure[];
  /** Requests the browser's host rule stopped (local-only scopes), in the order they failed. */
  blocked: BlockedRequest[];
}

export interface CrawlOptions {
  /** Browser factory, given the Chromium args to use; injectable for tests. Defaults to headless Chromium. */
  launch?: (args: string[]) => Promise<Browser>;
  /** Aborted on Ctrl-C: the current page finishes, then the crawl stops as `interrupted`. */
  signal?: AbortSignal;
}

const VIEWPORT = { width: 1280, height: 800 };
const NAV_TIMEOUT_MS = 30_000;
const LOAD_SETTLE_CAP_MS = 5000;

/** Page id: `sha256(normalisedUrl + '|' + (spaStateKey ?? '')).slice(0, 12)` (section 5). */
export function pageId(url: string, stateKey?: string): string {
  return shortHash(`${url}|${stateKey ?? ''}`);
}

/**
 * Breadth-first crawl from `cfg.baseURL` (CR-2–CR-8): one browser, one fresh context per visit,
 * deterministic order, depth/page/pattern limits and the run budget. Never throws for a single
 * page: failures are logged and returned in `failures`.
 */
export async function crawl(
  cfg: CrawlConfig,
  hooks: CrawlHooks,
  budget: Budget,
  log: Logger,
  opts: CrawlOptions = {},
): Promise<CrawlResult> {
  const { scope } = cfg;
  const queue = new CrawlQueue({
    maxDepth: scope.maxDepth,
    maxPages: scope.maxPages,
    maxPerPattern: scope.maxPerPattern,
  });
  const pages: PageRecord[] = [];
  const failures: PageFailure[] = [];

  // robots.txt only matters for real sites; local targets are the user's own app (CR-8).
  const robots = isLocalTarget(cfg.baseURL) ? [] : await fetchRobots(new URL(cfg.baseURL).origin);
  if (robots.length) log.debug(`robots.txt: ${robots.length} Disallow rules`);

  queue.push({ url: cfg.baseURL, depth: 0, reachedBy: { kind: 'start', label: 'start' } });

  // handleSIGINT off: Playwright would otherwise kill the browser (and maybe exit) on Ctrl-C before
  // the orchestrator can finish the current page and write partial results.
  const launch =
    opts.launch ??
    ((args: string[]) => chromium.launch({ headless: true, handleSIGINT: false, args }));
  const args = hostBlockArgs(cfg.scope.allowedDomains);
  if (args.length)
    log.debug('network: off-scope hosts are blocked in the browser (local-only scope)');
  const browser = await launch(args);
  const blocked: BlockedRequest[] = [];
  let stopReason: RunResult['stopReason'] = 'done';
  try {
    for (let item = queue.next(); item; item = queue.next()) {
      if (opts.signal?.aborted) {
        stopReason = 'interrupted';
        break;
      }
      // The LLM-call budget belongs to the form phase; it never stops the crawl.
      const exhausted = budget.exhausted();
      if (exhausted && exhausted !== 'max-llm-calls') {
        stopReason = exhausted;
        break;
      }
      if (robots.length && isDisallowed(pathOf(item.url), robots)) {
        log.debug(`skip (robots.txt): ${pathOf(item.url)}`);
        continue;
      }
      const record = await visit(browser, item, cfg, hooks, queue, log, failures, blocked);
      pages.push(record);
      budget.tickPage();
      const n = record.issueIds.length;
      log.info(
        `[${pages.length}/${scope.maxPages}] d${record.depth} ${pathOf(record.url)} ` +
          `(${record.status}, ${record.loadMs}ms, ${n} issue${n === 1 ? '' : 's'})`,
      );
    }
  } finally {
    await browser.close().catch(() => undefined);
  }

  // The queue refused pages because of maxPages, so the crawl did not really finish.
  if (stopReason === 'done' && queue.skipped().some((s) => s.reason === 'max-pages')) {
    stopReason = 'max-pages';
  }
  return { pages, stopReason, skipped: queue.skipped(), failures, blocked };
}

async function visit(
  browser: Browser,
  item: QueueItem,
  cfg: CrawlConfig,
  hooks: CrawlHooks,
  queue: CrawlQueue,
  log: Logger,
  failures: PageFailure[],
  blocked: BlockedRequest[],
): Promise<PageRecord> {
  const url = normalise(item.url);
  const record: PageRecord = {
    id: pageId(url, item.stateKey),
    url,
    pattern: patternOf(url),
    title: '',
    depth: item.depth,
    ...(item.parentId !== undefined && { parentId: item.parentId }),
    reachedBy: item.reachedBy,
    status: 0,
    loadMs: 0,
    formIds: [],
    issueIds: [],
  };

  const context = await browser.newContext({
    viewport: VIEWPORT,
    ...(cfg.auth.storageState !== undefined && { storageState: cfg.auth.storageState }),
  });
  try {
    const page = await context.newPage();
    const guards = guard(context, page, log);
    const blockedHere: BlockedRequest[] = [];
    page.on('requestfailed', (req) => {
      if (!isBlockedRequest(req.url(), req.failure()?.errorText, cfg.scope.allowedDomains)) return;
      const b = {
        pageId: record.id,
        url: req.url(),
        resourceType: req.resourceType(),
        reason: BLOCKED_LABEL,
      };
      if (blockedHere.some((x) => x.url === b.url)) return;
      blockedHere.push(b);
      blocked.push(b);
      log.debug(`${BLOCKED_LABEL}: ${b.resourceType} ${b.url}`);
    });
    try {
      await hooks.beforePage?.(page, context, item);

      const t0 = performance.now();
      const response = await page.goto(item.url, { waitUntil: 'load', timeout: NAV_TIMEOUT_MS });
      record.loadMs = Math.round(performance.now() - t0);
      record.status = response?.status() ?? 0;
      await settle(page, guards, LOAD_SETTLE_CAP_MS);
      record.title = await page.title();
      await hooks.afterLoad?.(page, record);

      // A redirect lands on another URL: don't visit that one again later.
      const landed = page.url();
      if (normalise(landed) !== url) queue.markSeen(dedupeKey(landed));

      await hooks.onForm?.(page, record);

      if (item.depth < cfg.scope.maxDepth) {
        await explorePage(page, item, record, cfg, guards, queue, log);
      }
      await hooks.onPage?.(page, record);
    } catch (err) {
      const message = (err as Error).message.split('\n')[0] ?? String(err);
      const doc = blockedHere.find((b) => b.resourceType === 'document');
      if (doc && message.includes(BLOCKED_ERROR)) {
        // A redirect off a local-only scope: the guard did its job; not a bug in the app.
        log.warn(`${BLOCKED_LABEL}: ${pathOf(url)} led to ${new URL(doc.url).origin}`);
      } else {
        log.warn(`page failed: ${pathOf(url)}: ${message}`);
        failures.push({ pageId: record.id, url, message });
      }
    } finally {
      guards.dispose();
    }
  } finally {
    await context.close().catch(() => undefined);
  }
  return record;
}

async function explorePage(
  page: Page,
  item: QueueItem,
  record: PageRecord,
  cfg: CrawlConfig,
  guards: ReturnType<typeof guard>,
  queue: CrawlQueue,
  log: Logger,
): Promise<void> {
  const child = (url: string, reachedBy: QueueItem['reachedBy'], stateKey?: string): QueueItem => ({
    url,
    depth: item.depth + 1,
    parentId: record.id,
    reachedBy,
    ...(stateKey !== undefined && { stateKey }),
  });

  const candidates = await discover(page, cfg);

  // Links: queued by URL, never clicked. The denylist still applies (a GET can be destructive).
  const links: QueueItem[] = [];
  for (const c of candidates) {
    if (c.href === undefined) continue;
    const reason = denyReason(c, cfg.safety.denyRe);
    if (reason) {
      log.debug(`skip (denylist): "${c.label}" (${reason})`);
      continue;
    }
    // Fragments are dropped: `#main` is the same page. Hash routes come from interactions.
    links.push(child(normalise(c.href), { kind: c.kind, label: c.label }));
  }
  // Popups opened by the page load itself (window.open on load).
  for (const url of await guards.popups()) {
    if (url.startsWith('http')) links.push(child(normalise(url), { kind: 'link', label: 'popup' }));
  }
  queue.pushBatch(links.filter((l) => inScope(l.url, cfg.scope)));

  const batches = await exploreInteractions(page, candidates, {
    pageUrl: page.url(),
    cfg,
    guards,
    log,
  });
  for (const batch of batches) {
    queue.pushBatch(batch.map((f) => child(f.url, { kind: f.kind, label: f.label }, f.stateKey)));
  }
}
