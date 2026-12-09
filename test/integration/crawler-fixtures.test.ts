import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { discover, nameFromSnapshot, visibleLinks } from '../../src/crawler/discover.js';
import { exploreInteractions, guard, settle, type Found } from '../../src/crawler/interact.js';
import { stateKey, trackSpa } from '../../src/crawler/spa.js';
import { createLogger } from '../../src/core/logger.js';
import { Budget } from '../../src/core/budget.js';
import type { PageRecord } from '../../src/core/types.js';
import { crawl } from '../../src/crawler/crawler.js';
import { loadConfig, type CliFlags } from '../../src/config/load.js';
import type { ScopeRules } from '../../src/core/url.js';
import { startSite, type Site } from '../helpers/site.js';

let site: Site;
let browser: Browser;
let scope: ScopeRules;

beforeAll(async () => {
  site = await startSite();
  browser = await chromium.launch();
  scope = { allowedDomains: ['localhost'], includeRe: [/^\//], excludeRe: [/^\/admin/, /logout/] };
});

afterAll(async () => {
  await browser?.close();
  await site?.stop();
});

async function open(path: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(`${site.url}${path}`);
  return page;
}

describe('nameFromSnapshot', () => {
  it.each([
    ['- button "More" [expanded=false]', 'More'],
    ['- tab "Settings" [selected]', 'Settings'],
    ['- button "Say \\"hi\\""', 'Say "hi"'],
    ['- button', null],
    ['- button ""', ''],
  ])('%j → %j', (snap, name) => {
    expect(nameFromSnapshot(snap)).toBe(name);
  });
});

describe('discover (fixture page)', () => {
  it('returns visible in-scope links only, in document order', async () => {
    const page = await open('/discover');
    const links = await visibleLinks(page, scope);
    expect(links.map((l) => [new URL(l.url).pathname, l.label, l.kind])).toEqual([
      ['/b-page', 'Beta', 'link'],
      ['/a-page', 'Alpha', 'link'],
    ]);
    await page.context().close();
  });

  it('finds the hidden menu link once the menu is shown', async () => {
    const page = await open('/discover');
    await page.evaluate(() => {
      document.querySelector('[role=menu]')?.removeAttribute('hidden');
    });
    const links = await visibleLinks(page, scope);
    expect(links.find((l) => l.url.endsWith('/menu-item'))?.kind).toBe('menu');
    await page.context().close();
  });

  it('returns controls in label order, without hidden, disabled or duplicate elements', async () => {
    const page = await open('/discover');
    const cands = await discover(page, { scope });
    const controls = cands.filter((c) => !c.href);
    expect(controls.map((c) => [c.kind, c.label])).toEqual([
      ['button', 'Collapsed region toggle'],
      ['button', 'Delete account'],
      ['menu', 'More'],
      ['button', 'Open help'],
      ['tab', 'Overview'],
      ['button', 'Remove later'],
      ['button', 'Save'],
      ['tab', 'Settings'],
      ['button', 'Zebra'],
      ['button', 'Zebra'],
    ]);
    // Links first, controls after.
    expect(cands.slice(0, 2).map((c) => c.label)).toEqual(['Beta', 'Alpha']);
    await page.context().close();
  });

  it('marks submit buttons in forms and records formaction', async () => {
    const page = await open('/discover');
    const cands = await discover(page, { scope });
    const save = cands.find((c) => c.label === 'Save');
    const remove = cands.find((c) => c.label === 'Remove later');
    expect(save?.submitInForm).toBe(true);
    expect(remove?.submitInForm).toBe(false);
    expect(remove?.formaction).toBe('/api/account/delete');
    expect(cands.find((c) => c.label === 'More')?.hasPopup).toBe(true);
    await page.context().close();
  });

  it('gives each duplicate-named control its own locator', async () => {
    const page = await open('/discover');
    const zebras = (await discover(page, { scope })).filter((c) => c.label === 'Zebra');
    expect(zebras).toHaveLength(2);
    const [a, b] = await Promise.all(
      zebras.map((z) =>
        z.locator.evaluate((el) => Array.from(document.body.querySelectorAll('*')).indexOf(el)),
      ),
    );
    expect(a).not.toBe(b);
    await page.context().close();
  });
});

const DENY = ['delete', 'remove', 'log ?out', 'sign ?out', 'pay now', 'cancel', 'unsubscribe'].map(
  (d) => new RegExp(d, 'i'),
);

interface Explored {
  page: Page;
  found: Found[];
  lines: string[];
}

async function explore(
  path: string,
  beforeInteract?: (page: Page) => Promise<void>,
): Promise<Explored> {
  const lines: string[] = [];
  const log = createLogger({ verbose: true, color: false, write: (l) => lines.push(l) });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const guards = guard(ctx, page, log);
  await page.goto(`${site.url}${path}`);
  await settle(page, guards);
  const cands = await discover(page, { scope });
  await beforeInteract?.(page);
  const batches = await exploreInteractions(page, cands, {
    pageUrl: page.url(),
    cfg: { scope, safety: { denyRe: DENY } },
    guards,
    log,
  });
  guards.dispose();
  return { page, found: batches.flat(), lines };
}

const rel = (f: Pick<Found, 'url'>) => {
  const u = new URL(f.url);
  return `${u.pathname}${u.hash}`;
};

describe('exploreInteractions (fixture pages)', () => {
  it('opens a hover-only menu through the hover fallback', async () => {
    const { page, found } = await explore('/hover');
    expect(found.map((f) => [rel(f), f.kind, f.label])).toEqual([
      ['/hover-a', 'menu', 'Shop → Hats'],
      ['/hover-b', 'menu', 'Shop → Boots'],
    ]);
    await page.context().close();
  });

  it('captures a pushState route and hash-route tabs, then restores the page', async () => {
    const { page, found } = await explore('/spa');
    const byUrl = Object.fromEntries(found.map((f) => [rel(f), f]));
    expect(Object.keys(byUrl).sort()).toEqual(['/spa#/login', '/spa#/register', '/spa-details']);
    expect(byUrl['/spa-details']).toMatchObject({ kind: 'spa', label: 'Open details' });
    expect(byUrl['/spa-details']?.stateKey).toBeUndefined();
    expect(byUrl['/spa#/login']).toMatchObject({ kind: 'tab', label: 'Login view' });
    expect(byUrl['/spa#/register']).toMatchObject({ kind: 'tab' });
    // Since Task 3.14 a hash route is part of the normalised URL, so the URL alone tells the
    // states apart and no state key is needed.
    expect(byUrl['/spa#/login']?.stateKey).toBeUndefined();
    expect(byUrl['/spa#/register']?.stateKey).toBeUndefined();
    expect(new URL(page.url()).pathname).toBe('/spa');
    await page.context().close();
  });

  it('closes popups (keeping their URL) and dismisses dialogs', async () => {
    const { page, found, lines } = await explore('/popup');
    expect(found.map((f) => [rel(f), f.kind])).toEqual([['/help', 'button']]);
    expect(page.context().pages()).toHaveLength(1);
    expect(lines.some((l) => l.includes('dialog dismissed (confirm)'))).toBe(true);
    expect(lines.some((l) => l.includes('dialog dismissed (alert)'))).toBe(true);
    await page.context().close();
  });

  it('never clicks denylisted or submit buttons, and logs the skips', async () => {
    site.posts.length = 0;
    const { page, lines } = await explore('/danger');
    expect(site.posts).toEqual(['/api/refresh']);
    expect(lines).toContain('debug skip (denylist): "Delete account" (label matches /delete/i)');
    expect(lines).toContain('debug skip (denylist): "Tidy up" (text matches /remove/i)');
    expect(lines).toContain('debug skip (denylist): "Save note" (submit button inside a form)');
    await page.context().close();
  });

  it('tries one control per role + name, so repeated buttons leave the cap for the rest', async () => {
    const { page, found, lines } = await explore('/repeat');
    // 25 "Add to basket" buttons sort before "Open sidenav"; trying each one would use up the
    // 20-interaction cap and the hidden Help link would never be revealed.
    expect(found.map((f) => [rel(f), f.label])).toEqual([['/help', 'Open sidenav → Help']]);
    expect(
      lines.filter((l) => l.includes('skip (same role + name): button "Add to basket"')),
    ).toHaveLength(24);
    expect(lines.some((l) => l.includes('interaction cap'))).toBe(false);
    await page.context().close();
  });

  it('reloads a #/ page between interactions, so an overlay left open does not block the next click', async () => {
    const { page, found, lines } = await explore('/overlay#/home');
    // The language menu's backdrop would intercept the "Open sidenav" click after a plain goto.
    expect(found.map((f) => [rel(f), f.label])).toEqual([['/help', 'Open sidenav → Help']]);
    expect(lines.filter((l) => l.includes('reload (hash route)'))).toHaveLength(1);
    // (The language button's own hover fallback fails behind its backdrop; that one is expected.)
    expect(lines.some((l) => l.includes('interaction failed: button "Open sidenav"'))).toBe(false);
    await page.context().close();
  });

  it('does not reload pages without a #/ route', async () => {
    const { page, lines } = await explore('/repeat');
    expect(lines.some((l) => l.includes('reload (hash route)'))).toBe(false);
    await page.context().close();
  });

  it('re-checks the live element right before clicking', async () => {
    site.posts.length = 0;
    const { page, lines } = await explore('/danger', async (p) => {
      // Same name (so the locator still resolves), but now it would post to a delete endpoint.
      await p.locator('#ok').evaluate((el) => el.setAttribute('formaction', '/api/account/delete'));
    });
    expect(site.posts).toEqual([]);
    expect(
      lines.some((l) =>
        l.includes('skip (denylist): "Refresh" (live: formaction matches /delete/i)'),
      ),
    ).toBe(true);
    await page.context().close();
  });
});

describe('spa helpers', () => {
  it('trackSpa records pushState and hash navigations', async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${site.url}/spa`);
    const t = trackSpa(page);
    await page.getByRole('button', { name: 'Open details' }).click();
    await page.evaluate(() => (location.hash = '#/login'));
    await expect.poll(() => t.changes().length).toBe(2);
    expect(t.changes().map((u) => new URL(u).pathname + new URL(u).hash)).toEqual([
      '/spa-details',
      '/spa-details#/login',
    ]);
    t.reset();
    expect(t.changes()).toEqual([]);
    t.dispose();
    await ctx.close();
  });

  it('stateKey is stable for the same view and changes with the view', async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${site.url}/spa#/login`);
    const a = await stateKey(page);
    await page.reload();
    expect(await stateKey(page)).toBe(a);
    await page.evaluate(() => (location.hash = '#/register'));
    await expect.poll(() => stateKey(page)).not.toBe(a);
    await ctx.close();
  });
});

describe('crawl (fixture site)', () => {
  const run = async (flags: CliFlags = {}) => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'explorer-crawl-'));
    const cfg = await loadConfig({ url: site.url, cwd, flags: { depth: 2, ...flags } });
    const budget = new Budget({
      maxPages: cfg.scope.maxPages,
      maxRunMs: cfg.scope.maxRunMinutes * 60_000,
      maxLlmCalls: 0, // must not stop the crawl
    });
    const lines: string[] = [];
    const log = createLogger({ verbose: true, color: false, write: (l) => lines.push(l) });
    const calls = { before: 0, afterLoad: 0, onPage: 0, onForm: 0 };
    const order: string[] = [];
    const result = await crawl(
      cfg,
      {
        beforePage: () => void (calls.before++, order.push('before')),
        afterLoad: (_p, r) => {
          calls.afterLoad++;
          order.push('afterLoad');
          // afterLoad may replace the wall-clock load time (M2 navigation timing).
          r.loadMs = 4242;
          r.issueIds = ['x', 'y'];
        },
        onPage: () => void (calls.onPage++, order.push('onPage')),
        onForm: () => void (calls.onForm++, order.push('onForm')),
      },
      budget,
      log,
    );
    return { cfg, result, lines, calls, order };
  };

  const summary = (pages: PageRecord[]) => {
    const byId = new Map(pages.map((p) => [p.id, p]));
    return pages.map((p) => [
      new URL(p.url).pathname,
      p.depth,
      p.parentId ? new URL(byId.get(p.parentId)!.url).pathname : null,
      p.reachedBy.kind,
      p.reachedBy.label,
      p.status,
    ]);
  };

  it('maps the site through links, menus, SPA routes and popups, and is repeatable', async () => {
    site.posts.length = 0;
    const first = await run();
    const second = await run();
    const { result, calls } = first;
    expect(result.stopReason).toBe('done');
    expect(result.failures).toEqual([]);
    expect(summary(second.result.pages)).toEqual(summary(result.pages));
    expect(second.result.pages.map((p) => p.id)).toEqual(result.pages.map((p) => p.id));

    const rows = summary(result.pages);
    const find = (p: string, kind: string) => rows.find((r) => r[0] === p && r[3] === kind);
    expect(rows[0]).toEqual(['/', 0, null, 'start', 'start', 200]);
    expect(find('/hover-a', 'menu')).toEqual(['/hover-a', 2, '/hover', 'menu', 'Shop → Hats', 200]);
    expect(find('/spa-details', 'spa')).toBeDefined();
    expect(rows.filter((r) => r[0] === '/spa' && r[3] === 'tab').map((r) => r[4])).toEqual([
      'Login view',
      'Register view',
    ]);
    expect(find('/help', 'link')).toBeDefined(); // target=_blank link
    expect(rows.every((r) => (r[1] as number) <= 2)).toBe(true);
    expect(new Set(result.pages.map((p) => p.id)).size).toBe(result.pages.length);

    // Hooks ran once per page.
    expect(calls).toEqual({
      before: result.pages.length,
      afterLoad: result.pages.length,
      onPage: result.pages.length,
      onForm: result.pages.length,
    });
    // In visit order: before goto, after the first load, form detection, then after the visit.
    expect(first.order.slice(0, 8)).toEqual([
      'before',
      'afterLoad',
      'onForm',
      'onPage',
      'before',
      'afterLoad',
      'onForm',
      'onPage',
    ]);
    expect(result.pages.every((p) => p.loadMs === 4242)).toBe(true);
    // Destructive buttons were never clicked, in either crawl.
    expect(site.posts.filter((p) => p !== '/api/refresh')).toEqual([]);
    expect(first.lines).toContain(
      'debug skip (denylist): "Delete account" (label matches /delete/i)',
    );
    // One info line per page.
    expect(first.lines.filter((l) => /^\[\d+\/50\] d\d /.test(l))).toHaveLength(
      result.pages.length,
    );
    // …with the timing and the issue count (section 5 format).
    expect(first.lines).toContain('[1/50] d0 / (200, 4242ms, 2 issues)');
  });

  it('stops at maxPages', async () => {
    const { result } = await run({ maxPages: 3 });
    expect(result.pages).toHaveLength(3);
    expect(result.stopReason).toBe('max-pages');
  });

  it('respects maxDepth', async () => {
    const { result } = await run({ depth: 1 });
    expect(Math.max(...result.pages.map((p) => p.depth))).toBe(1);
    expect(result.skipped.length).toBe(0); // depth-1 pages are not explored at all
  });

  it('queues an href="#/…" hash route as its own page; an in-page #anchor is not', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'explorer-crawl-'));
    const cfg = await loadConfig({ url: `${site.url}/hash-links`, cwd, flags: { depth: 1 } });
    const budget = new Budget({ maxPages: 50, maxRunMs: 600_000, maxLlmCalls: 0 });
    const result = await crawl(cfg, {}, budget, createLogger({ write: () => undefined }));
    expect(result.pages.map((p) => [rel({ url: p.url }), p.reachedBy.kind])).toEqual([
      ['/hash-links', 'start'],
      ['/hash-links#/faq', 'link'],
    ]);
  });

  it('records a failing page and carries on', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'explorer-crawl-'));
    const cfg = await loadConfig({ url: site.url, cwd, flags: { depth: 1 } });
    const budget = new Budget({ maxPages: 50, maxRunMs: 600_000, maxLlmCalls: 0 });
    const log = createLogger({ write: () => undefined });
    let n = 0;
    const result = await crawl(
      cfg,
      {
        onPage: () => {
          if (++n === 2) throw new Error('boom');
        },
      },
      budget,
      log,
    );
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.message).toBe('boom');
    expect(result.pages.length).toBeGreaterThan(2);
  });
});
