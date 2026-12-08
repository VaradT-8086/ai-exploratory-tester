import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { attach } from '../../src/checks/attach.js';
import { createPageChecks } from '../../src/checks/index.js';
import { createLogger } from '../../src/core/logger.js';
import type { PageRecord } from '../../src/core/types.js';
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

describe('createPageChecks (real Chromium, real axe)', () => {
  const cfg = {
    baseURL: '',
    scope: { allowedDomains: ['localhost'], includeRe: [/^\//], excludeRe: [] },
    safety: { denyRe: [/delete/i], iHavePermission: false },
    checks: { slowPageMs: 3000, axeTags: ['wcag2a', 'wcag2aa', 'wcag21aa'], ignoreConsole: [] },
  };

  it('finds the page-load problems, sets loadMs from navigation timing, and checks links once', async () => {
    const lines: string[] = [];
    const log = createLogger({ verbose: true, color: false, write: (l) => lines.push(l) });
    const checks = createPageChecks({ ...cfg, baseURL: site.url }, log);
    const context = await browser.newContext();
    const record: PageRecord = {
      id: 'p1',
      url: `${site.url}/`,
      pattern: '/',
      title: '',
      depth: 0,
      reachedBy: { kind: 'start', label: 'start' },
      status: 0,
      loadMs: 99_999,
      formIds: [],
      issueIds: [],
    };
    try {
      const page = await context.newPage();
      checks.before(page, context);
      const res = await page.goto(record.url, { waitUntil: 'load' });
      record.status = res?.status() ?? 0;
      await page.waitForResponse((r) => r.url().endsWith('/api/on-load'));
      await checks.afterLoad(page, record);
      const findings = await checks.after(page, record);

      expect(record.loadMs).toBeGreaterThan(0);
      expect(record.loadMs).toBeLessThan(5000); // navigation timing, not the placeholder
      expect(findings.map((f) => f.type).sort()).toEqual([
        'a11y',
        'api-failure',
        'console-error',
        'page-exception',
      ]);
      expect(findings.find((f) => f.type === 'a11y')?.evidence.ruleId).toBe('image-alt');
      expect(findings.find((f) => f.type === 'console-error')?.message).toBe(
        'console error on load',
      );

      const out = await checks.checkLinks([], [record], { timeoutMs: 2000 });
      expect(out.map((o) => [o.pageId, o.finding.type, o.finding.evidence.url])).toEqual([
        ['p1', 'broken-link', 'http://127.0.0.1:9/nothing-listens-here'],
      ]);
      expect(lines).toContain('debug link not checked (other host): https://example.com/external');
    } finally {
      await context.close();
    }
  });
});
