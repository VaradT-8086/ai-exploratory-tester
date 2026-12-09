import type { BrowserContext, Page } from 'playwright';
import type { Logger } from '../core/logger.js';
import { isBlockedRequest } from '../core/netguard.js';
import type { Finding, PageRecord } from '../core/types.js';
import { pathOf, type ScopeRules } from '../core/url.js';
import { fromAxe, runAxe } from './a11y.js';
import { attach, type PageEvents } from './attach.js';
import { checkConsole, checkExceptions } from './console.js';
import {
  checkDocument,
  checkOutboundLinks,
  linkTargets,
  pageLinks,
  type ProbeOptions,
} from './links.js';
import { finishEvidence, startEvidence } from './evidence.js';
import { checkApi } from './network.js';
import { checkTiming, loadMsFrom, readNavTiming, type NavTiming } from './timing.js';

/** The part of the resolved config the checks read. */
export interface ChecksConfig {
  baseURL: string;
  scope: ScopeRules;
  safety: { denyRe: readonly RegExp[]; iHavePermission: boolean };
  checks: { slowPageMs: number; axeTags: readonly string[]; ignoreConsole: readonly string[] };
  /** Absolute report dir; evidence goes to `<outDir>/assets`. */
  report: { outDir: string };
}

/** What `afterLoad` measured on the first load of a page. */
export interface LoadFacts {
  nav?: NavTiming;
  axe: Finding[];
}

/**
 * All per-page checks over the buffered events and the load facts (pure, so it is tested with
 * recorded fixtures): document status, API calls, exceptions, console errors, timing, axe.
 */
export function runChecks(
  record: Pick<PageRecord, 'url' | 'status' | 'loadMs'>,
  events: PageEvents,
  facts: LoadFacts,
  cfg: Pick<ChecksConfig, 'checks'>,
): Finding[] {
  return [
    ...checkDocument(record),
    ...checkApi(events),
    ...checkExceptions(events),
    ...checkConsole(record, events, cfg.checks.ignoreConsole),
    ...checkTiming(record, facts.nav, cfg.checks.slowPageMs),
    ...facts.axe,
  ];
}

/** A check (or a crawl step) that crashed: recorded as a `page-exception`, the run goes on (NF-5). */
export function failureFinding(phase: string, url: string, err: unknown): Finding {
  const error = err instanceof Error ? (err.message.split('\n')[0] ?? err.message) : String(err);
  return {
    type: 'page-exception',
    title: `${phase} failed on ${pathOf(url)}`,
    message: `${phase} failed: ${error}`,
    evidence: { phase, url, error },
  };
}

interface PageState {
  events: PageEvents;
  context: BrowserContext;
  facts: LoadFacts;
  failures: Finding[];
  /** The renderer crashed during the visit: no reload for the screenshot. */
  crashed: boolean;
}

/** The checks as crawl hooks, plus the end-of-run link check. One instance per run. */
export interface PageChecks {
  /** Before `goto`: attach the listeners and start tracing. */
  before(page: Page, context: BrowserContext): Promise<void>;
  /** After the first load: navigation timing (updates `record.loadMs`) and axe, once. */
  afterLoad(page: Page, record: PageRecord): Promise<void>;
  /**
   * After the visit: every per-page finding, with screenshot + trace saved when there is at
   * least one (CHK-6). Also remembers the page's links for `checkLinks`.
   */
  after(page: Page, record: PageRecord): Promise<Finding[]>;
  /** Probe uncrawled and off-scope links once each; findings keyed by referring page. */
  checkLinks(
    uncrawled: readonly { url: string; parentId?: string }[],
    visited: readonly PageRecord[],
    opts?: ProbeOptions,
  ): Promise<{ pageId: string; finding: Finding }[]>;
}

/** Create the per-run checks. Imports nothing from the crawler: `run.ts` wires the hooks. */
export function createPageChecks(cfg: ChecksConfig, log: Logger): PageChecks {
  const pages = new WeakMap<Page, PageState>();
  const linksByPage = new Map<string, { url: string; links: string[] }>();

  return {
    async before(page, context) {
      const state: PageState = {
        events: attach(page, (url, err) => isBlockedRequest(url, err, cfg.scope.allowedDomains)),
        context,
        facts: { axe: [] },
        failures: [],
        crashed: false,
      };
      pages.set(page, state);
      page.once('crash', () => (state.crashed = true));
      try {
        await startEvidence(context);
      } catch (err) {
        log.debug(`tracing not started on ${pathOf(page.url())}: ${String(err)}`);
      }
    },

    async afterLoad(page, record) {
      const state = pages.get(page);
      if (!state) return;
      try {
        const nav = await readNavTiming(page);
        if (nav) state.facts.nav = nav;
        record.loadMs = loadMsFrom(nav, record.loadMs);
      } catch (err) {
        log.debug(`navigation timing unavailable on ${pathOf(record.url)}: ${String(err)}`);
      }
      try {
        state.facts.axe = fromAxe(await runAxe(page, cfg.checks.axeTags));
      } catch (err) {
        state.failures.push(failureFinding('check:a11y', record.url, err));
      }
    },

    async after(page, record) {
      const state = pages.get(page);
      if (!state) return [];
      try {
        linksByPage.set(record.id, { url: record.url, links: await pageLinks(page) });
      } catch (err) {
        log.debug(`could not read links on ${pathOf(record.url)}: ${String(err)}`);
      }
      const findings = [...runChecks(record, state.events, state.facts, cfg), ...state.failures];
      try {
        const paths = await finishEvidence(
          state.context,
          page,
          record,
          findings.length > 0,
          cfg.report.outDir,
          { crashed: state.crashed },
        );
        for (const f of findings) Object.assign(f, paths);
      } catch (err) {
        log.warn(`evidence not saved for ${pathOf(record.url)}: ${String(err)}`);
      }
      return findings;
    },

    async checkLinks(uncrawled, visited, opts) {
      const { targets, skipped } = linkTargets(uncrawled, linksByPage, visited, {
        scope: cfg.scope,
        denyRe: cfg.safety.denyRe,
        iHavePermission: cfg.safety.iHavePermission,
      });
      for (const s of skipped) log.debug(`link not checked (${s.reason}): ${s.url}`);
      log.debug(`checking ${targets.length} uncrawled/off-scope links`);
      return checkOutboundLinks(targets, cfg.baseURL, opts);
    },
  };
}
