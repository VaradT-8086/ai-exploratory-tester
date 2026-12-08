import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { discover, nameFromSnapshot, visibleLinks } from '../../src/crawler/discover.js';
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
