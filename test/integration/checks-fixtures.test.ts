import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { attach } from '../../src/checks/attach.js';
import { setCurrentAction } from '../../src/core/action.js';
import { startSite, type Site } from '../helpers/site.js';

const DIR = path.resolve(import.meta.dirname, '../fixtures/checks-site');

let site: Site;
let browser: Browser;

beforeAll(async () => {
  site = await startSite(DIR, { '/api/on-load': 500, '/api/on-click': 503 });
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  await site?.stop();
});

describe('attach (real Chromium)', () => {
  it('catches load-time events because it is attached before goto, and tags click-time ones', async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const events = attach(page);
      await page.goto(site.url, { waitUntil: 'load' });
      await page.waitForResponse((r) => r.url().endsWith('/api/on-load'));

      setCurrentAction(page, 'button: Load more');
      await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/api/on-click')),
        page.getByRole('button', { name: 'Load more' }).click(),
      ]);
      setCurrentAction(page, undefined);
      await page.waitForTimeout(100); // let the console event for the 503 arrive

      expect(events.pageErrors).toHaveLength(1);
      expect(events.pageErrors[0]).toMatchObject({ name: 'TypeError', message: 'thrown on load' });
      expect(events.pageErrors[0]?.action).toBeUndefined();

      expect(events.responses).toEqual([
        { url: `${site.url}/api/on-load`, method: 'GET', status: 500, resourceType: 'fetch' },
        {
          url: `${site.url}/api/on-click`,
          method: 'GET',
          status: 503,
          resourceType: 'fetch',
          action: 'button: Load more',
        },
      ]);

      const texts = events.consoleMessages.map((m) => m.text);
      expect(texts).toContain('console error on load');
      // Chromium's own "Failed to load resource" line points at the failing resource.
      const failed = events.consoleMessages.filter((m) => m.text.startsWith('Failed to load'));
      expect(failed.map((m) => m.locationUrl).sort()).toEqual([
        `${site.url}/api/on-click`,
        `${site.url}/api/on-load`,
      ]);
      expect(events.failedRequests).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
