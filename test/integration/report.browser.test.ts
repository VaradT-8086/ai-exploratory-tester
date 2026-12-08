import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildReport } from '../../src/report/build.js';
import { fixtureResult } from '../fixtures/report/result.js';

let browser: Browser;
let url: string;
let context: BrowserContext;
let page: Page;
let offsite: string[];
let errors: string[];

beforeAll(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'report-browser-'));
  await mkdir(path.join(dir, 'assets'));
  browser = await chromium.launch();
  // A real 8×6 PNG, so the lightbox can prove the image decoded.
  const shooter = await browser.newPage({ viewport: { width: 8, height: 6 } });
  await shooter.screenshot({ path: path.join(dir, 'assets', 'prod.png') });
  await shooter.close();
  await writeFile(path.join(dir, 'results.json'), JSON.stringify(fixtureResult()));
  url = pathToFileURL(await buildReport(path.join(dir, 'results.json'), dir, { cwd: dir })).href;
});

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  await context?.close();
  context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  page = await context.newPage();
  offsite = [];
  errors = [];
  page.on('request', (r) => {
    if (!r.url().startsWith('file:')) offsite.push(r.url());
  });
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
});

const visibleIssues = () => page.locator('tbody.issue:visible');
const count = () => page.locator('#count').textContent();

describe('report in a browser from file://', () => {
  it('loads offline with no network requests, console errors or injected script', async () => {
    await expect(page.title()).resolves.toBe('Explorer report · localhost:3000');
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBe(
      undefined,
    );
    expect(await visibleIssues().count()).toBe(3);
    expect(offsite).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('filters by summary card, type, text and clears with the total card', async () => {
    await page.locator('.card[data-sev="critical"]').click();
    expect(await visibleIssues().count()).toBe(2);
    expect(await count()).toBe('Showing 2 of 3 issues');
    await expect(page.locator('#f-sev').inputValue()).resolves.toBe('critical');

    await page.locator('.card[data-type="slow-page"]').click();
    expect(await visibleIssues().count()).toBe(1);
    await expect(page.locator('#f-sev').inputValue()).resolves.toBe('');

    await page.locator('.card.total').click();
    await page.locator('#f-q').fill('REVIEWS/1');
    expect(await visibleIssues().count()).toBe(1);
    await page.locator('#f-q').fill('no such thing');
    expect(await visibleIssues().count()).toBe(0);
    await expect(page.locator('#no-issues').isVisible()).resolves.toBe(true);

    await page.locator('.card.total').click();
    await page.locator('#f-type').selectOption('page-exception');
    expect(await visibleIssues().count()).toBe(1);
  });

  it('filters by a site-map node and clears with the page chip', async () => {
    await page.locator('#sitemap .pf[data-page="p1"]').click();
    expect(await visibleIssues().count()).toBe(2);
    await expect(page.locator('#f-page-label').textContent()).resolves.toBe('/products/1');
    // Clicking a node inside <summary> filters without collapsing it.
    await page.locator('#sitemap .pf[data-page="prod"]').click();
    expect(await page.locator('#sitemap details').first().getAttribute('open')).toBe('');
    await page.locator('#f-page-clear').click();
    expect(await visibleIssues().count()).toBe(3);
    await expect(page.locator('#f-page').isVisible()).resolves.toBe(false);
  });

  it('collapses and expands the tree', async () => {
    const p1 = page.locator('#sitemap .pf[data-page="p1"]');
    await page.locator('#tree-collapse').click();
    await expect(p1.isVisible()).resolves.toBe(false);
    await page.locator('#tree-expand').click();
    await expect(p1.isVisible()).resolves.toBe(true);
  });

  it('expands a row, opens the screenshot lightbox and copies the trace command', async () => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const toggle = page.locator('.toggle').first();
    await toggle.click();
    await expect(toggle.getAttribute('aria-expanded')).resolves.toBe('true');
    const detail = page.locator('tr.detail').first();
    await expect(detail.isVisible()).resolves.toBe(true);

    const isOpen = () => page.locator('#lightbox').evaluate((d: HTMLDialogElement) => d.open);
    await detail.locator('.thumb').click();
    expect(await isOpen()).toBe(true);
    const natural = await page
      .locator('#lightbox-img')
      .evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth));
    expect(natural).toBe(8);
    await expect(page.locator('#lightbox-img').isVisible()).resolves.toBe(true);
    await page.keyboard.press('Escape');
    expect(await isOpen()).toBe(false);
    // A click on the backdrop closes it too.
    await detail.locator('.thumb').click();
    await page.mouse.click(5, 5);
    expect(await isOpen()).toBe(false);

    await detail.locator('.copy').click();
    await expect.poll(() => detail.locator('.copy').textContent()).toBe('Copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      'npx playwright show-trace assets/prod.zip',
    );
    expect(errors).toEqual([]);
  });

  it('has no horizontal scroll at 390 px', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.locator('.toggle').first().click();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
