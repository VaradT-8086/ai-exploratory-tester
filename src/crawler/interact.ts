import type { BrowserContext, Locator, Page, Request } from 'playwright';
import { setCurrentAction } from '../core/action.js';
import { shortHash } from '../core/hash.js';
import type { Logger } from '../core/logger.js';
import type { ReachKind } from '../core/types.js';
import { inScope, isSameDocumentHashRoute, normalise, type ScopeRules } from '../core/url.js';
import { denyReason, type DenyTarget } from './denylist.js';
import { visibleLinks, type Candidate } from './discover.js';
import { stateKey } from './spa.js';

/** At most this many non-link candidates are tried per page (Task 2.3). */
export const MAX_INTERACTIONS = 20;
const CLICK_TIMEOUT_MS = 2000;
const SETTLE_CAP_MS = 2000;
const QUIET_MS = 300;

/** Something an interaction revealed that the crawler should visit. */
export interface Found {
  url: string;
  kind: ReachKind;
  label: string;
  /** Set for hash-route states, whose normalised URL alone doesn't identify them. */
  stateKey?: string;
}

/** Network, popup and dialog bookkeeping for one page visit. */
export interface PageGuards {
  /** Requests started and not yet finished or failed. */
  inflight(): number;
  /** URLs of popups and new tabs opened so far (each was closed immediately). */
  popups(): Promise<string[]>;
  dispose(): void;
}

/**
 * Attach the per-visit guards: auto-dismiss dialogs, close popups and new tabs (keeping their
 * URLs), and count in-flight requests for `settle`. Call after the visit's page is created.
 */
export function guard(context: BrowserContext, page: Page, log: Logger): PageGuards {
  const pending = new Set<Request>();
  const opened: Promise<string>[] = [];

  const onRequest = (r: Request): void => void pending.add(r);
  const onDone = (r: Request): void => void pending.delete(r);
  page.on('request', onRequest);
  page.on('requestfinished', onDone);
  page.on('requestfailed', onDone);

  page.on('dialog', (d) => {
    log.debug(`dialog dismissed (${d.type()}): ${d.message().slice(0, 120)}`);
    d.dismiss().catch(() => undefined);
  });

  const onPage = (p: Page): void => {
    if (p === page) return;
    opened.push(
      (async () => {
        await p
          .waitForLoadState('domcontentloaded', { timeout: CLICK_TIMEOUT_MS })
          .catch(() => undefined);
        const url = p.url();
        await p.close().catch(() => undefined);
        log.debug(`popup closed: ${url}`);
        return url;
      })(),
    );
  };
  context.on('page', onPage);

  return {
    inflight: () => pending.size,
    popups: () => Promise.all(opened),
    dispose: () => {
      page.off('request', onRequest);
      page.off('requestfinished', onDone);
      page.off('requestfailed', onDone);
      context.off('page', onPage);
    },
  };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Wait until the page has loaded and no request has been in flight for 300 ms, capped at
 * `capMs`. Polling and websockets never settle, so the cap always wins there (pitfall #1).
 */
export async function settle(page: Page, guards: PageGuards, capMs = SETTLE_CAP_MS): Promise<void> {
  const deadline = performance.now() + capMs;
  await page.waitForLoadState('load', { timeout: capMs }).catch(() => undefined);
  let quietSince = guards.inflight() === 0 ? performance.now() : Infinity;
  while (performance.now() < deadline) {
    if (guards.inflight() > 0) quietSince = Infinity;
    else if (quietSince === Infinity) quietSince = performance.now();
    else if (performance.now() - quietSince >= QUIET_MS) return;
    await sleep(25);
  }
}

/**
 * Go back to `urlBefore` after an interaction navigated: `goBack()`, then wait up to 2 s for the
 * URL to match. If it doesn't (SPAs often ignore back), navigate there directly (pitfall #3).
 */
export async function restore(
  page: Page,
  urlBefore: string,
  guards: PageGuards,
  log?: Logger,
): Promise<void> {
  await page.goBack({ timeout: CLICK_TIMEOUT_MS }).catch(() => null);
  try {
    await page.waitForURL((u) => u.href === urlBefore, { timeout: CLICK_TIMEOUT_MS });
  } catch {
    await reopen(page, urlBefore, log);
  }
  await settle(page, guards);
}

/**
 * `goto(url)`, plus a reload when that goto stays in the same document on a hash route
 * (`#/…`): otherwise an overlay left open by the last interaction (a Material menu backdrop, a
 * snackbar) survives the reset and blocks every later click. Other URLs: just the goto.
 */
export async function reopen(page: Page, url: string, log?: Logger): Promise<void> {
  const sameDoc = isSameDocumentHashRoute(page.url(), url);
  await page.goto(url, { waitUntil: 'load' });
  if (sameDoc) {
    log?.debug(`reload (hash route): ${url}`);
    await page.reload({ waitUntil: 'load' });
  }
}

/** Re-read the element right before acting on it, in case a re-render changed what it is. */
async function liveTarget(locator: Locator, label: string): Promise<DenyTarget | null> {
  try {
    return await locator.evaluate(
      (el, name) => {
        const form = el.closest('form');
        const tag = el.tagName;
        const type = (el.getAttribute('type') ?? '').toLowerCase();
        const isSubmit =
          (tag === 'BUTTON' && (type === '' || type === 'submit')) ||
          (tag === 'INPUT' && (type === 'submit' || type === 'image'));
        return {
          label: el.getAttribute('aria-label') ?? name,
          text: (el as HTMLElement).innerText ?? el.textContent ?? '',
          href: el.getAttribute('href') ?? undefined,
          formaction: el.getAttribute('formaction') ?? undefined,
          submitInForm: Boolean(form) && isSubmit,
        };
      },
      label,
      { timeout: CLICK_TIMEOUT_MS },
    );
  } catch {
    return null; // gone after the reset
  }
}

export interface InteractOptions {
  /** URL of the page being explored; interactions start from a fresh load of it. */
  pageUrl: string;
  cfg: { scope: ScopeRules; safety: { denyRe: readonly RegExp[] } };
  guards: PageGuards;
  log: Logger;
  maxInteractions?: number;
}

const revealKind = (cand: Candidate, linkKind: ReachKind): ReachKind => {
  if (cand.kind === 'tab') return 'tab';
  if (cand.kind === 'menu' || cand.hasPopup || linkKind === 'menu') return 'menu';
  return 'button';
};

/**
 * Try each non-link candidate (label order, at most 20) and report what it revealed. This is
 * the crawler's only place that clicks or hovers, and the denylist check is its first step.
 * Only the first control of each role + name is tried, so a grid of identical buttons ("Add to
 * Basket" ×15) uses one interaction, not the whole cap.
 * Returns one batch of finds per candidate tried, in candidate order.
 */
export async function exploreInteractions(
  page: Page,
  candidates: readonly Candidate[],
  opts: InteractOptions,
): Promise<Found[][]> {
  const { cfg, guards, log } = opts;
  const max = opts.maxInteractions ?? MAX_INTERACTIONS;
  const batches: Found[][] = [];
  let dirty = false;
  let tried = 0;
  const seenControls = new Set<string>();
  // Aria snapshot of the fresh page. After an interaction the page is reset only if its URL or
  // snapshot differs from this, which saves a reload for clicks that changed nothing.
  let baseline: string | null = null;

  for (const cand of candidates) {
    if (cand.href !== undefined) continue; // links are queued by URL, never clicked
    if (seenControls.has(cand.describe)) {
      log.debug(`skip (same role + name): ${cand.describe}`);
      continue;
    }
    seenControls.add(cand.describe);
    const reason = denyReason(cand, cfg.safety.denyRe);
    if (reason) {
      log.debug(`skip (denylist): "${cand.label}" (${reason})`);
      continue;
    }
    if (tried >= max) {
      log.debug(`skip (interaction cap ${max}): "${cand.label}"`);
      continue;
    }

    try {
      if (dirty || page.url() !== opts.pageUrl) {
        await reopen(page, opts.pageUrl, log);
        await settle(page, guards);
        baseline = null;
      }
      baseline ??= await fingerprint(page);
      dirty = false;

      // Second gate on the live element: the locator may resolve to something else now.
      const live = await liveTarget(cand.locator, cand.label);
      if (!live) {
        log.debug(`skip (gone): ${cand.describe}`);
        continue;
      }
      const liveReason = denyReason(live, cfg.safety.denyRe);
      if (liveReason) {
        log.debug(`skip (denylist): "${cand.label}" (live: ${liveReason})`);
        continue;
      }

      tried += 1;
      const found = await interactOnce(page, cand, opts);
      dirty =
        baseline === null || page.url() !== opts.pageUrl || (await fingerprint(page)) !== baseline;
      batches.push(found);
      log.debug(`${cand.describe} → ${found.length} found`);
    } catch (err) {
      dirty = true;
      log.debug(`interaction failed: ${cand.describe}: ${(err as Error).message.split('\n')[0]}`);
    } finally {
      setCurrentAction(page, undefined);
    }
  }
  return batches;
}

/** Hash of the whole page's aria snapshot, or null if it can't be read. */
async function fingerprint(page: Page): Promise<string | null> {
  try {
    return shortHash(await page.locator('body').ariaSnapshot({ timeout: CLICK_TIMEOUT_MS }));
  } catch {
    return null;
  }
}

async function interactOnce(page: Page, cand: Candidate, opts: InteractOptions): Promise<Found[]> {
  const { cfg, guards } = opts;
  const linkUrls = async () => new Set((await visibleLinks(page, cfg.scope)).map((l) => l.url));
  const before = await linkUrls();
  const urlBefore = page.url();
  const popupsBefore = (await guards.popups()).length;
  await page.evaluate(() => {
    (window as unknown as { __explorerDoc?: boolean }).__explorerDoc = true;
  });
  setCurrentAction(page, `${cand.kind}: ${cand.label}`);

  await cand.locator.click({ timeout: CLICK_TIMEOUT_MS });
  await settle(page, guards);

  const found: Found[] = [];
  for (const url of (await guards.popups()).slice(popupsBefore)) {
    if (inScope(url, cfg.scope))
      found.push({ url, kind: revealKind(cand, 'link'), label: cand.label });
  }

  const urlAfter = page.url();
  if (normalise(urlAfter) !== normalise(urlBefore)) {
    // Navigated: a pushState (same document) or a full load.
    const sameDoc = await page
      .evaluate(() => (window as unknown as { __explorerDoc?: boolean }).__explorerDoc === true)
      .catch(() => false);
    const kind: ReachKind =
      cand.kind === 'tab' ? 'tab' : cand.kind === 'menu' ? 'menu' : sameDoc ? 'spa' : 'button';
    if (inScope(urlAfter, cfg.scope)) found.push({ url: urlAfter, kind, label: cand.label });
    else opts.log.debug(`out of scope after ${cand.describe}: ${urlAfter}`);
    await restore(page, urlBefore, guards, opts.log);
    return found;
  }

  if (urlAfter !== urlBefore && inScope(urlAfter, cfg.scope)) {
    // Only the hash changed: a hash-routed SPA state. The state key tells such states apart.
    const key = await stateKey(page);
    found.push({
      url: urlAfter,
      kind: cand.kind === 'tab' ? 'tab' : 'spa',
      label: cand.label,
      stateKey: key,
    });
    await restore(page, urlBefore, guards, opts.log);
    return found;
  }

  // Same URL: collect links the interaction made visible (menus, dropdowns, in-place tabs).
  let revealed = (await visibleLinks(page, cfg.scope)).filter((l) => !before.has(l.url));
  if (revealed.length === 0 && cand.hasPopup) {
    // Hover-only menus: move away, hover, and read the links in the same step (pitfall #2).
    await page.mouse.move(0, 0);
    await cand.locator.hover({ timeout: CLICK_TIMEOUT_MS });
    revealed = (await visibleLinks(page, cfg.scope)).filter((l) => !before.has(l.url));
  }
  for (const l of revealed)
    found.push({ url: l.url, kind: revealKind(cand, l.kind), label: `${cand.label} → ${l.label}` });
  return found;
}
