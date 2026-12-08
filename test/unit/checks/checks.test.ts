import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fromAxe, type AxeViolation } from '../../../src/checks/a11y.js';
import { emptyEvents, type PageEvents } from '../../../src/checks/attach.js';
import { checkConsole, checkExceptions, topFrameUrl } from '../../../src/checks/console.js';
import { checkDocument } from '../../../src/checks/links.js';
import { checkApi } from '../../../src/checks/network.js';
import { checkTiming, loadMsFrom, type NavTiming } from '../../../src/checks/timing.js';
import { failureFinding, runChecks } from '../../../src/checks/index.js';

/** A page visit recorded from bug-zoo (BUGS=all), origin rewritten to localhost:3000. */
interface Recorded {
  url: string;
  status: number;
  nav: NavTiming;
  events: PageEvents;
  violations: AxeViolation[];
}
const fixture = (name: string): Recorded =>
  JSON.parse(
    readFileSync(path.resolve(import.meta.dirname, `../../fixtures/checks/${name}.json`), 'utf8'),
  ) as Recorded;

const CFG = { checks: { slowPageMs: 1000, axeTags: [], ignoreConsole: ['favicon.ico'] } };
const O = 'http://localhost:3000';

/** runChecks over a recorded visit, as the crawl hooks would call it. */
function check(name: string) {
  const r = fixture(name);
  return runChecks(
    { url: r.url, status: r.status, loadMs: loadMsFrom(r.nav, 0) },
    r.events,
    { nav: r.nav, axe: fromAxe(r.violations) },
    CFG,
  );
}

describe('runChecks over recorded bug-zoo visits', () => {
  it('B01 /about-us: one http-error; the console "Failed to load resource" line is not repeated', () => {
    const f = check('about-us-404');
    expect(f.map((x) => x.type)).toEqual(['http-error']);
    expect(f[0]).toMatchObject({
      title: 'HTTP 404 on /about-us',
      evidence: { method: 'GET', url: `${O}/about-us`, status: 404 },
    });
  });

  it('B03 /products/2: api-failure on page load (no action) plus image-alt, nothing else', () => {
    const f = check('product-2');
    expect(f.map((x) => x.type)).toEqual(['api-failure', 'a11y']);
    expect(f[0]).toMatchObject({
      title: 'API GET /api/reviews/2 → 500',
      message: 'GET /api/reviews/2 returned HTTP 500 during page load.',
      evidence: { method: 'GET', url: `${O}/api/reviews/2`, status: 500, resourceType: 'fetch' },
    });
    expect(f[0]?.evidence).not.toHaveProperty('action');
    expect(f[1]?.evidence).toMatchObject({ ruleId: 'image-alt', impact: 'critical', nodes: 1 });
  });

  it('B04 /cart: page-exception whose message starts with TypeError and whose source is app.js', () => {
    const f = check('cart');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      type: 'page-exception',
      message: "TypeError: Cannot read properties of undefined (reading 'map')",
      evidence: { name: 'TypeError', source: `${O}/js/app.js` },
    });
  });

  it('B10 /account + Orders tab: page-exception from spa.js, tagged with the tab action', () => {
    const f = check('account-tab-orders');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      type: 'page-exception',
      evidence: { source: `${O}/js/spa.js`, action: 'tab: Orders' },
    });
  });

  it('B05 /search: slow-page with the navigation timing as evidence', () => {
    const r = fixture('search-slow');
    const f = check('search-slow');
    expect(f.map((x) => x.type)).toEqual(['slow-page']);
    expect(f[0]?.evidence).toEqual({
      url: `${O}/search`,
      loadMs: r.nav.loadEventEnd,
      slowPageMs: 1000,
      timing: r.nav,
    });
  });

  it('B07 /contact and B08 /checkout: the expected axe rules', () => {
    expect(check('contact').map((x) => x.evidence.ruleId)).toEqual(['label']);
    expect(check('checkout').map((x) => x.evidence.ruleId)).toEqual(['color-contrast']);
  });
});

describe('checkDocument', () => {
  it.each([
    [200, 0],
    [302, 0],
    [399, 0],
    [400, 1],
    [404, 1],
    [500, 1],
    [503, 1],
  ])('status %i → %i finding(s)', (status, n) => {
    expect(checkDocument({ url: `${O}/x`, status })).toHaveLength(n);
  });
  it('keeps the query string in the title (it is part of the page)', () => {
    expect(checkDocument({ url: `${O}/products?page=3`, status: 500 })[0]?.title).toBe(
      'HTTP 500 on /products?page=3',
    );
  });
  it('ignores status 0 (no response; the crawl failure covers it)', () => {
    expect(checkDocument({ url: `${O}/x`, status: 0 })).toEqual([]);
  });
});

describe('checkApi', () => {
  const ev = (patch: Partial<PageEvents>): PageEvents => ({ ...emptyEvents(), ...patch });

  it('covers fetch and xhr only', () => {
    const f = checkApi(
      ev({
        responses: [
          { url: `${O}/a`, method: 'GET', status: 500, resourceType: 'fetch' },
          { url: `${O}/b`, method: 'POST', status: 422, resourceType: 'xhr' },
          { url: `${O}/c.png`, method: 'GET', status: 404, resourceType: 'image' },
          { url: `${O}/d`, method: 'GET', status: 404, resourceType: 'document' },
        ],
      }),
    );
    expect(f.map((x) => x.title)).toEqual(['API GET /a → 500', 'API POST /b → 422']);
  });

  it('reports a repeated call once, keeping the first (page-load) occurrence', () => {
    const r = { url: `${O}/api/reviews/1`, method: 'GET', status: 500, resourceType: 'fetch' };
    const f = checkApi(ev({ responses: [r, { ...r, action: 'menu: More' }, r] }));
    expect(f).toHaveLength(1);
    expect(f[0]?.evidence).not.toHaveProperty('action');
  });

  it('names the action in progress', () => {
    const f = checkApi(
      ev({
        responses: [
          {
            url: `${O}/api/x`,
            method: 'GET',
            status: 503,
            resourceType: 'fetch',
            action: 'tab: A',
          },
        ],
      }),
    );
    expect(f[0]?.message).toBe('GET /api/x returned HTTP 503 during "tab: A".');
    expect(f[0]?.evidence.action).toBe('tab: A');
  });

  it('reports failed fetch/xhr requests, except aborts', () => {
    const f = checkApi(
      ev({
        failedRequests: [
          { url: `${O}/a`, method: 'GET', resourceType: 'fetch', errorText: 'net::ERR_FAILED' },
          { url: `${O}/b`, method: 'GET', resourceType: 'xhr', errorText: 'net::ERR_ABORTED' },
          { url: `${O}/c`, method: 'GET', resourceType: 'script', errorText: 'net::ERR_FAILED' },
        ],
      }),
    );
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      type: 'api-failure',
      evidence: { url: `${O}/a`, error: 'net::ERR_FAILED' },
    });
  });
});

describe('checkConsole', () => {
  const doc = { url: `${O}/p`, status: 200 };
  const failed = (url: string) => ({
    text: 'Failed to load resource: the server responded with a status of 404 (Not Found)',
    locationUrl: url,
  });

  it('reports console errors once per page', () => {
    const m = { text: 'boom', locationUrl: `${O}/js/app.js` };
    const f = checkConsole(doc, { ...emptyEvents(), consoleMessages: [m, m] }, []);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ type: 'console-error', title: 'Console error: boom' });
  });

  it('drops messages matching ignoreConsole in the text or the source URL', () => {
    const f = checkConsole(
      doc,
      {
        ...emptyEvents(),
        consoleMessages: [failed(`${O}/favicon.ico`), { text: 'noisy favicon.ico warning' }],
      },
      ['favicon.ico'],
    );
    expect(f).toEqual([]);
  });

  it('drops "Failed to load resource" for the failing document and API calls only', () => {
    const events: PageEvents = {
      ...emptyEvents(),
      responses: [
        { url: `${O}/api/a`, method: 'GET', status: 500, resourceType: 'fetch' },
        { url: `${O}/img.png`, method: 'GET', status: 404, resourceType: 'image' },
      ],
      consoleMessages: [failed(`${O}/p`), failed(`${O}/api/a`), failed(`${O}/img.png`)],
    };
    const f = checkConsole({ url: `${O}/p`, status: 404 }, events, []);
    // The broken image has no other check, so its console line is the report.
    expect(f.map((x) => x.evidence.url)).toEqual([`${O}/img.png`]);
  });

  it('keeps a "Failed to load resource" line for the document when the document was fine', () => {
    const f = checkConsole(doc, { ...emptyEvents(), consoleMessages: [failed(`${O}/p`)] }, []);
    expect(f).toHaveLength(1);
  });

  it('clips long titles to one line', () => {
    const f = checkConsole(
      doc,
      { ...emptyEvents(), consoleMessages: [{ text: 'x'.repeat(300) }] },
      [],
    );
    expect(f[0]?.title.length).toBeLessThanOrEqual('Console error: '.length + 100);
    expect(f[0]?.message).toHaveLength(300);
  });
});

describe('checkExceptions', () => {
  it('reports a repeated exception once, and different sources separately', () => {
    const e = (src: string) => ({
      name: 'TypeError',
      message: 'x is undefined',
      stack: `TypeError: x is undefined\n    at ${O}/js/${src}.js:1:2`,
    });
    const f = checkExceptions({ ...emptyEvents(), pageErrors: [e('app'), e('app'), e('spa')] });
    expect(f.map((x) => x.evidence.source)).toEqual([`${O}/js/app.js`, `${O}/js/spa.js`]);
  });

  it('keeps at most 12 stack lines', () => {
    const stack = [
      'Error: deep',
      ...Array.from({ length: 30 }, (_, i) => `    at f${i} (${O}/a.js:${i}:1)`),
    ].join('\n');
    const f = checkExceptions({
      ...emptyEvents(),
      pageErrors: [{ name: 'Error', message: 'deep', stack }],
    });
    expect(String(f[0]?.evidence.stack).split('\n')).toHaveLength(12);
  });

  it('works without a stack', () => {
    const f = checkExceptions({ ...emptyEvents(), pageErrors: [{ name: 'Error', message: 'm' }] });
    expect(f[0]).toMatchObject({ message: 'Error: m', title: 'Uncaught Error: m' });
    expect(f[0]?.evidence).not.toHaveProperty('source');
  });
});

describe('topFrameUrl', () => {
  it.each([
    [
      `TypeError: x\n    at http://h:1/js/app.js:102:48\n    at http://h:1/js/app.js:116:3`,
      'http://h:1/js/app.js',
    ],
    [`Error: x\n    at fn (http://h/a/b.js?v=2:3:4)`, 'http://h/a/b.js?v=2'],
    [`Error: x\n    at <anonymous>:1:1`, undefined],
    [undefined, undefined],
  ])('%s → %s', (stack, url) => {
    expect(topFrameUrl(stack)).toBe(url);
  });
});

describe('timing', () => {
  const nav = (loadEventEnd: number): NavTiming => ({
    responseStart: 1,
    responseEnd: 2,
    domContentLoaded: 3,
    loadEventEnd,
    transferSize: 100,
  });
  it('loadMs comes from navigation timing, with the wall clock as the fallback', () => {
    expect(loadMsFrom(nav(812), 900)).toBe(812);
    expect(loadMsFrom(nav(0), 900)).toBe(900);
    expect(loadMsFrom(undefined, 900)).toBe(900);
  });
  it('is slow only above the threshold', () => {
    expect(checkTiming({ url: `${O}/a`, loadMs: 3000 }, nav(3000), 3000)).toEqual([]);
    const f = checkTiming({ url: `${O}/a`, loadMs: 3001 }, undefined, 3000);
    expect(f[0]).toMatchObject({
      type: 'slow-page',
      title: 'Slow page: /a (3001 ms)',
      evidence: { loadMs: 3001, slowPageMs: 3000 },
    });
    expect(f[0]?.evidence).not.toHaveProperty('timing');
  });
});

describe('fromAxe', () => {
  it('one finding per rule, sorted by rule id, with the first 3 targets', () => {
    const v = (id: string, n: number, impact: string | null = 'serious'): AxeViolation => ({
      id,
      impact,
      help: `help ${id}`,
      helpUrl: `https://dequeuniversity.com/rules/axe/4.11/${id}`,
      nodes: Array.from({ length: n }, (_, i) => ({ target: [`#${id}-${i}`] })),
    });
    const f = fromAxe([v('label', 5), v('color-contrast', 1, null)]);
    expect(f.map((x) => x.evidence.ruleId)).toEqual(['color-contrast', 'label']);
    expect(f[0]?.evidence).toMatchObject({ impact: 'unknown', nodes: 1 });
    expect(f[1]).toMatchObject({
      type: 'a11y',
      title: 'a11y label: help label',
      message: 'help label (elements affected: 5).',
      evidence: { nodes: 5, targets: ['#label-0', '#label-1', '#label-2'] },
    });
  });
  it('joins nested (iframe / shadow DOM) targets', () => {
    const f = fromAxe([
      {
        id: 'x',
        impact: 'minor',
        help: 'h',
        helpUrl: 'u',
        nodes: [{ target: ['iframe', ['#a', '#b']] }],
      },
    ]);
    expect(f[0]?.evidence.targets).toEqual(['iframe #a #b']);
  });
});

describe('failureFinding', () => {
  it('is a page-exception with the phase and the first line of the error', () => {
    const f = failureFinding('check:a11y', `${O}/p`, new Error('axe crashed\nat line 2'));
    expect(f).toEqual({
      type: 'page-exception',
      title: 'check:a11y failed on /p',
      message: 'check:a11y failed: axe crashed',
      evidence: { phase: 'check:a11y', url: `${O}/p`, error: 'axe crashed' },
    });
  });
});
