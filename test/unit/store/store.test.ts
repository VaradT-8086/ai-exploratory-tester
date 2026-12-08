import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Finding, FormRecord, PageRecord } from '../../../src/core/types.js';
import { RunStore, writeResults, type ResultMeta } from '../../../src/store/store.js';

const page = (id: string, p: string): PageRecord => ({
  id,
  url: `http://localhost:3000${p}`,
  pattern: p,
  title: p,
  depth: 0,
  reachedBy: { kind: 'link', label: p },
  status: 200,
  loadMs: 100,
  formIds: [],
  issueIds: [],
});
const META: ResultMeta = {
  startedAt: '2026-12-08T10:00:00.000Z',
  finishedAt: '2026-12-08T10:01:00.000Z',
  baseURL: 'http://localhost:3000',
  configSummary: { baseURL: 'http://localhost:3000' },
  stopReason: 'done',
};
const imgAlt = (n: number, shot?: string): Finding => ({
  type: 'a11y',
  title: 'a11y image-alt: Images must have alternative text',
  message: `Images must have alternative text (elements affected: ${n}).`,
  evidence: { ruleId: 'image-alt', impact: 'critical', nodes: n },
  ...(shot !== undefined && { screenshot: shot, trace: shot.replace('.png', '.zip') }),
});
const api = (id: number, action?: string): Finding => ({
  type: 'api-failure',
  title: `API GET /api/reviews/${id} → 500`,
  message: `GET /api/reviews/${id} returned HTTP 500.`,
  evidence: {
    method: 'GET',
    url: `http://localhost:3000/api/reviews/${id}`,
    status: 500,
    ...(action !== undefined && { action }),
  },
});
const slow: Finding = {
  type: 'slow-page',
  title: 'Slow page: /search (4012 ms)',
  message: '/search took 4012 ms to load (threshold 3000 ms).',
  evidence: { url: 'http://localhost:3000/search', loadMs: 4012 },
};

describe('RunStore grouping (CHK-7)', () => {
  it('merges equal fingerprints: occurrences, unique pageIds, first screenshot and trace', () => {
    const s = new RunStore();
    const [first] = s.addIssues('p1', [imgAlt(1)]);
    expect(s.addIssues('p2', [imgAlt(3, 'assets/p2.png')])).toEqual([first]);
    s.addIssues('p3', [imgAlt(2, 'assets/p3.png')]);
    s.addIssues('p2', [imgAlt(3)]);
    expect(s.issues).toHaveLength(1);
    expect(s.issues[0]).toMatchObject({
      id: first,
      pageId: 'p1',
      occurrences: 4,
      pageIds: ['p1', 'p2', 'p3'],
      screenshot: 'assets/p2.png',
      trace: 'assets/p2.zip',
      severity: 'major',
      message: 'Images must have alternative text (elements affected: 1).',
    });
  });

  it('keeps the worse severity when a merged occurrence is worse', () => {
    const s = new RunStore();
    s.addIssues('p1', [api(1, 'menu: More')]);
    expect(s.issues[0]?.severity).toBe('major');
    s.addIssues('p2', [api(2)]); // same fingerprint, on page load → critical
    expect(s.issues).toHaveLength(1);
    expect(s.issues[0]?.severity).toBe('critical');
  });

  it('returns each touched issue id once', () => {
    const s = new RunStore();
    const ids = s.addIssues('p1', [api(1), slow, api(2)]);
    expect(ids).toHaveLength(2);
    expect(s.issues.map((i) => i.occurrences)).toEqual([2, 1]);
  });

  it('copies the evidence, so later changes to a shared finding do not leak in', () => {
    const s = new RunStore();
    const f = api(1);
    s.addIssues('p1', [f]);
    (f.evidence as { status: number }).status = 200;
    expect(s.issues[0]?.evidence.status).toBe(500);
  });
});

describe('RunStore.toResult', () => {
  it('orders issues by severity, occurrences, then title; pages in visit order with issueIds', () => {
    const s = new RunStore();
    for (const p of [page('p1', '/'), page('p2', '/products/1'), page('p3', '/search')])
      s.addPage(p);
    s.addIssues('p3', [slow]);
    s.addIssues('p1', [imgAlt(1)]);
    s.addIssues('p2', [imgAlt(2), api(1, 'tab: x')]);
    s.addIssues('p2', [api(1)]);
    const r = s.toResult(META);
    expect(r.issues.map((i) => [i.type, i.severity, i.occurrences])).toEqual([
      ['api-failure', 'critical', 2],
      ['a11y', 'major', 2],
      ['slow-page', 'minor', 1],
    ]);
    expect(r.pages.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
    const id = (t: string) => r.issues.find((i) => i.type === t)?.id;
    expect(r.pages.map((p) => p.issueIds)).toEqual([
      [id('a11y')],
      [id('api-failure'), id('a11y')],
      [id('slow-page')],
    ]);
    expect(r).toMatchObject({
      version: 1,
      ...META,
      forms: [],
      flows: [],
      llm: { calls: 0, cacheHits: 0, inputTokens: 0, outputTokens: 0, estCostUsd: 0 },
    });
  });

  it('breaks ties by title so the order does not depend on arrival order', () => {
    const mk = (order: Finding[]) => {
      const s = new RunStore();
      for (const f of order) s.addIssues('p', [f]);
      return s.toResult(META).issues.map((i) => i.title);
    };
    const a = {
      ...slow,
      title: 'A slow',
      message: '/a took 1 ms',
      evidence: { url: 'http://h/a' },
    };
    const b = {
      ...slow,
      title: 'B slow',
      message: '/b took 1 ms',
      evidence: { url: 'http://h/b' },
    };
    expect(mk([b, a])).toEqual(mk([a, b]));
  });

  it('is a snapshot: later additions do not change an earlier result', () => {
    const s = new RunStore();
    s.addIssues('p1', [slow]);
    const r = s.toResult(META);
    s.addIssues('p2', [slow]);
    expect(r.issues[0]?.occurrences).toBe(1);
  });
});

describe('forms and flows', () => {
  const form = (id: string): FormRecord => ({
    id,
    pageId: 'p1',
    url: 'http://localhost:3000/signup',
    fields: [],
    actionLog: [],
    results: [],
  });
  it('rejects a duplicate form and patches by id', () => {
    const s = new RunStore();
    expect(s.addForm(form('f1'))).toBe(true);
    expect(s.addForm(form('f1'))).toBe(false);
    s.updateForm('f1', { purpose: 'Sign up', id: 'hijack' });
    s.updateForm('nope', { purpose: 'x' });
    expect(s.forms).toEqual([{ ...form('f1'), purpose: 'Sign up' }]);
    s.addFlow({ kind: 'signup', formIds: ['f1'], startUrl: '/signup', verified: false });
    expect(s.toResult(META).flows).toHaveLength(1);
  });
});

describe('writeResults', () => {
  it('writes pretty JSON that round-trips', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'explorer-results-'));
    const s = new RunStore();
    s.addPage(page('p1', '/'));
    s.addIssues('p1', [imgAlt(1, 'assets/p1.png'), slow]);
    const r = s.toResult(META);
    const file = await writeResults(r, path.join(dir, 'report'));
    expect(file).toBe(path.join(dir, 'report', 'results.json'));
    const text = await readFile(file, 'utf8');
    expect(text.startsWith('{\n  "version": 1,')).toBe(true);
    expect(text.endsWith('}\n')).toBe(true);
    expect(JSON.parse(text)).toEqual(r);
  });
});
