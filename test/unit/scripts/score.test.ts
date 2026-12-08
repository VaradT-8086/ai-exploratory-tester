import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Issue, IssueType, PageRecord } from '../../../src/core/types.js';
import {
  formatScore,
  main,
  matches,
  parseAnswerKey,
  scoreRun,
  type AnswerKey,
} from '../../../scripts/score.js';

const O = 'http://localhost:41234';
const page = (id: string, p: string): PageRecord => ({
  id,
  url: `${O}${p}`,
  pattern: p,
  title: p,
  depth: 1,
  reachedBy: { kind: 'link', label: p },
  status: 200,
  loadMs: 10,
  formIds: [],
  issueIds: [],
});
const PAGES = [
  page('home', '/'),
  page('p3', '/products?page=3'),
  page('prod1', '/products/1'),
  page('cart', '/cart'),
  page('orders', '/account/orders'),
  page('contact', '/contact'),
];
let n = 0;
const issue = (
  type: IssueType,
  pageIds: string[],
  evidence: Record<string, unknown> = {},
  title = `${type} issue`,
  message = title,
): Issue => ({
  id: `i${++n}`,
  type,
  severity: 'major',
  pageId: pageIds[0] ?? '',
  title,
  message,
  evidence,
  fingerprint: `fp${n}`,
  occurrences: pageIds.length,
  pageIds,
});
const urls = new Map(PAGES.map((p) => [p.id, p.url]));

describe('matches', () => {
  it('accepts a single type or a list of types (any-of)', () => {
    const i = issue('http-error', ['home'], { url: `${O}/about-us` });
    expect(matches(i, { type: 'http-error' }, urls)).toBe(true);
    expect(matches(i, { type: 'broken-link' }, urls)).toBe(false);
    expect(matches(i, { type: ['broken-link', 'http-error'] }, urls)).toBe(true);
    expect(matches(i, { type: ['page-exception', 'console-error'] }, urls)).toBe(false);
  });

  it('matches urlPattern against page paths including the query string', () => {
    const i = issue('http-error', ['p3']);
    expect(matches(i, { type: 'http-error', urlPattern: '/products?page=3' }, urls)).toBe(true);
    expect(matches(i, { type: 'http-error', urlPattern: '/products?page=2' }, urls)).toBe(false);
  });

  it('matches urlPattern against any page of a grouped issue', () => {
    const i = issue('page-exception', ['home', 'orders']);
    expect(matches(i, { type: 'page-exception', urlPattern: '/account/orders' }, urls)).toBe(true);
  });

  it('matches urlPattern against the evidence URL and broken-link referrers', () => {
    const api = issue('api-failure', ['prod1'], { url: `${O}/api/reviews/1` });
    expect(matches(api, { type: 'api-failure', urlPattern: '/api/reviews/' }, urls)).toBe(true);
    const link = issue('broken-link', ['home'], {
      url: `${O}/about-us`,
      referrers: [`${O}/contact`, 42],
    });
    expect(matches(link, { type: 'broken-link', urlPattern: '/about-us' }, urls)).toBe(true);
    expect(matches(link, { type: 'broken-link', urlPattern: '/contact' }, urls)).toBe(true);
    expect(matches(link, { type: 'broken-link', urlPattern: '/press' }, urls)).toBe(false);
  });

  it('matches axeRule exactly against evidence.ruleId', () => {
    const i = issue('a11y', ['contact'], { ruleId: 'label' });
    expect(matches(i, { type: 'a11y', axeRule: 'label' }, urls)).toBe(true);
    expect(matches(i, { type: 'a11y', axeRule: 'label-title-only' }, urls)).toBe(false);
    expect(matches(i, { type: 'a11y', axeRule: 'label', urlPattern: '/checkout' }, urls)).toBe(
      false,
    );
  });

  it('matches messageIncludes against the title or the message, case-sensitively', () => {
    const i = issue(
      'page-exception',
      ['cart'],
      {},
      'Uncaught TypeError: x',
      'TypeError: x is undefined',
    );
    expect(matches(i, { type: 'page-exception', messageIncludes: 'TypeError' }, urls)).toBe(true);
    expect(matches(i, { type: 'page-exception', messageIncludes: 'is undefined' }, urls)).toBe(
      true,
    );
    expect(matches(i, { type: 'page-exception', messageIncludes: 'typeerror' }, urls)).toBe(false);
  });

  it('ignores unknown page ids and unparseable URLs', () => {
    const i = issue('http-error', ['gone'], { url: 42 });
    expect(matches(i, { type: 'http-error', urlPattern: '/' }, urls)).toBe(false);
  });
});

const KEY: AnswerKey = parseAnswerKey({
  bugs: [
    {
      id: 'B01',
      slug: 'footer',
      phase: 2,
      match: { type: ['broken-link', 'http-error'], urlPattern: '/about-us' },
    },
    {
      id: 'B02',
      slug: 'page3',
      phase: 2,
      match: { type: 'http-error', urlPattern: '/products?page=3' },
    },
    {
      id: 'B04',
      slug: 'cart',
      phase: 2,
      match: { type: 'page-exception', urlPattern: '/cart', messageIncludes: 'TypeError' },
    },
    {
      id: 'B07',
      slug: 'labels',
      phase: 2,
      match: { type: 'a11y', axeRule: 'label', urlPattern: '/contact' },
    },
    {
      id: 'B11',
      slug: 'signup',
      phase: 3,
      match: { type: 'form-unexpected', urlPattern: '/signup' },
    },
  ],
  expectedNoise: [
    {
      match: { type: 'console-error', messageIncludes: 'third-party widget' },
      reason: 'vendor script',
    },
  ],
});

describe('scoreRun', () => {
  const issues = [
    issue('http-error', ['p3'], { url: `${O}/products?page=3`, status: 500 }),
    issue('page-exception', ['cart'], {}, 'Uncaught TypeError: boom', 'TypeError: boom'),
    issue('a11y', ['contact', 'home'], { ruleId: 'label' }),
    issue('console-error', ['home'], {}, 'Console error: third-party widget failed'),
    issue('slow-page', ['home'], { url: `${O}/` }),
    issue('page-exception', ['orders'], {}, 'Uncaught RangeError: x', 'RangeError: x'),
  ];
  const score = scoreRun({ pages: PAGES, issues }, KEY);

  it('marks bugs found or missed, with every matching issue', () => {
    expect(score.bugs.map((b) => [b.bug.id, b.found, b.issues.length])).toEqual([
      ['B01', false, 0],
      ['B02', true, 1],
      ['B04', true, 1],
      ['B07', true, 1],
      ['B11', false, 0],
    ]);
  });

  it('counts per phase', () => {
    expect(score.byPhase).toEqual({ 2: { found: 3, total: 4 }, 3: { found: 0, total: 1 } });
  });

  it('counts as false positives only issues that match no bug and no noise entry', () => {
    expect(score.falsePositives.map((i) => i.type)).toEqual(['slow-page', 'page-exception']);
    expect(score.noise.map((n) => [n.issue.type, n.reason])).toEqual([
      ['console-error', 'vendor script'],
    ]);
    expect(score.totalIssues).toBe(6);
  });

  it('lets one issue satisfy two bugs without counting it twice', () => {
    const key = parseAnswerKey({
      bugs: [
        { id: 'X1', slug: 'a', phase: 2, match: { type: 'http-error' } },
        { id: 'X2', slug: 'b', phase: 2, match: { type: 'http-error', urlPattern: '/products' } },
      ],
    });
    const s = scoreRun({ pages: PAGES, issues: [issues[0]!] }, key);
    expect(s.byPhase[2]).toEqual({ found: 2, total: 2 });
    expect(s.falsePositives).toEqual([]);
    expect(s.noise).toEqual([]);
  });

  it('prints a table with the phase totals and each false positive', () => {
    const text = formatScore(score, { pages: PAGES });
    expect(text).toContain(
      'B02  page3   2      FOUND   http-error · http-error issue · /products?page=3',
    );
    expect(text).toContain('B01  footer  2      missed  —');
    expect(text).toContain('Page bugs (phase 2): 3/4');
    expect(text).toContain('Form bugs (phase 3): 0/1');
    expect(text).toContain('False positives: 2\n  - major slow-page · slow-page issue · /');
    expect(text).toContain('Expected noise ignored: 1\n  - console-error');
    expect(text).toContain('— vendor script');
    expect(text.endsWith('Issues in results.json: 6\n')).toBe(true);
  });
});

describe('parseAnswerKey', () => {
  it('accepts the real bug-zoo/bugs.json (14 bugs, 10 in phase 2)', async () => {
    const key = parseAnswerKey(
      JSON.parse(
        await readFile(path.resolve(import.meta.dirname, '../../../bug-zoo/bugs.json'), 'utf8'),
      ),
    );
    expect(key.bugs).toHaveLength(14);
    expect(key.bugs.filter((b) => b.phase === 2)).toHaveLength(10);
  });

  it('requires a reason for every expected-noise entry', () => {
    expect(() =>
      parseAnswerKey({ bugs: [], expectedNoise: [{ match: { type: 'a11y' } }] }),
    ).toThrow();
    expect(() =>
      parseAnswerKey({ bugs: [], expectedNoise: [{ match: { type: 'a11y' }, reason: '' }] }),
    ).toThrow();
  });

  it('rejects unknown types and unknown match keys', () => {
    const bug = (match: unknown) => ({ bugs: [{ id: 'B', slug: 's', phase: 2, match }] });
    expect(() => parseAnswerKey(bug({ type: 'nope' }))).toThrow();
    expect(() => parseAnswerKey(bug({ type: [] }))).toThrow();
    expect(() => parseAnswerKey(bug({ type: 'a11y', urlPatern: '/x' }))).toThrow();
  });
});

describe('main', () => {
  it('prints the score and exits 0, whatever the score', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'explorer-score-'));
    const results = path.join(dir, 'results.json');
    const key = path.join(dir, 'bugs.json');
    await writeFile(results, JSON.stringify({ pages: PAGES, issues: [] }));
    await writeFile(key, JSON.stringify(KEY));
    let out = '';
    expect(main([results, key], (s) => void (out += s))).toBe(0);
    expect(out).toContain('Page bugs (phase 2): 0/4');
    expect(out).toContain('False positives: 0');
  });

  it('exits 2 when a file is missing or invalid', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'explorer-score-'));
    const bad = path.join(dir, 'bad.json');
    await writeFile(bad, '{ not json');
    let err = '';
    const quiet = () => undefined;
    expect(main([path.join(dir, 'missing.json')], quiet, (s) => void (err += s))).toBe(2);
    expect(err).toMatch(/^score: ENOENT/);
    expect(main([bad, bad], quiet, quiet)).toBe(2);
  });
});
