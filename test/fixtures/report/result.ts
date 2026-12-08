import type { Issue, PageRecord, RunResult } from '../../../src/core/types.js';

const O = 'http://localhost:3000';
export const XSS = `<script>window.__xss = 1</script>"'&`;

/** A page record for report fixtures. */
export function page(id: string, p: string, extra: Partial<PageRecord> = {}): PageRecord {
  return {
    id,
    url: `${O}${p}`,
    pattern: p,
    title: `Title ${p}`,
    depth: 1,
    parentId: 'home',
    reachedBy: { kind: 'link', label: p },
    status: 200,
    loadMs: 100,
    formIds: [],
    issueIds: [],
    ...extra,
  };
}

/** An issue for report fixtures. */
export function issue(id: string, extra: Partial<Issue> = {}): Issue {
  return {
    id,
    type: 'http-error',
    severity: 'major',
    pageId: 'home',
    title: `Issue ${id}`,
    message: `Message ${id}`,
    evidence: { status: 404 },
    fingerprint: id,
    occurrences: 1,
    pageIds: ['home'],
    ...extra,
  };
}

/** A small run with every issue severity, a nested site map and hostile strings. */
export function fixtureResult(): RunResult {
  const pages = [
    page('home', '/', {
      depth: 0,
      parentId: undefined,
      reachedBy: { kind: 'start', label: 'start' },
    }),
    page('prod', '/products', { issueIds: ['i-crit'] }),
    page('p1', '/products/1', { parentId: 'prod', depth: 2, issueIds: ['i-crit', 'i-min'] }),
    page('xss', `/x?q=${encodeURIComponent('"><img>')}`, {
      title: XSS,
      reachedBy: { kind: 'menu', label: XSS },
      status: 500,
      issueIds: ['i-xss'],
    }),
  ];
  const issues = [
    issue('i-crit', {
      type: 'api-failure',
      severity: 'critical',
      pageId: 'prod',
      pageIds: ['prod', 'p1'],
      occurrences: 2,
      title: 'API GET /api/reviews/1 → 500',
      screenshot: 'assets/prod.png',
      trace: 'assets/prod.zip',
    }),
    issue('i-xss', {
      type: 'page-exception',
      severity: 'critical',
      pageId: 'xss',
      pageIds: ['xss'],
      title: XSS,
      message: `</script><!-- ${XSS}`,
      evidence: { stack: `</script><script>window.__xss = 2</script>`, url: 'javascript:alert(1)' },
      screenshot: 'javascript:alert(1)',
      trace: '/home/someone/x.zip',
    }),
    issue('i-min', { type: 'slow-page', severity: 'minor', pageId: 'p1', pageIds: ['p1'] }),
  ];
  return {
    version: 1,
    startedAt: '2026-12-08T10:00:00.000Z',
    finishedAt: '2026-12-08T10:00:42.400Z',
    baseURL: `${O}/`,
    configSummary: { forms: { enabled: false }, tests: { enabled: true } },
    pages,
    issues,
    forms: [],
    flows: [],
    llm: { calls: 0, cacheHits: 0, inputTokens: 0, outputTokens: 0, estCostUsd: 0 },
    stopReason: 'done',
  };
}
