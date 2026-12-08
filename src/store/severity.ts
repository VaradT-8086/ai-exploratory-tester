import type { Finding, IssueType, Severity } from '../core/types.js';

/** Severity order, worst first; also the sort order of the report. */
export const SEVERITY_RANK: Record<Severity, number> = { critical: 0, major: 1, minor: 2 };

const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);

/**
 * The single severity table (M-06 classification rules). Each rule reads only the finding's
 * evidence, so checks and the agent never decide severity themselves.
 */
export const SEVERITY_RULES: Record<IssueType, (evidence: Record<string, unknown>) => Severity> = {
  // The page's own document: 5xx critical, 4xx major.
  'http-error': (e) => ((num(e.status) ?? 0) >= 500 ? 'critical' : 'major'),
  'broken-link': () => 'major',
  // A 5xx caused by the page load itself is critical; anything during an interaction is major.
  'api-failure': (e) =>
    (num(e.status) ?? 0) >= 500 && e.action === undefined ? 'critical' : 'major',
  'page-exception': () => 'critical',
  'console-error': () => 'minor',
  'slow-page': () => 'minor',
  a11y: (e) => (e.impact === 'critical' || e.impact === 'serious' ? 'major' : 'minor'),
  // Phase 3 (M-10 judge rules): a crash is critical, any other unexpected outcome major.
  'form-unexpected': (e) => (e.category === 'crash' ? 'critical' : 'major'),
  'llm-error': () => 'major',
};

/** Severity of a finding, from `SEVERITY_RULES`. */
export function severityOf(f: Pick<Finding, 'type' | 'evidence'>): Severity {
  return SEVERITY_RULES[f.type](f.evidence);
}

/** The worse of two severities. */
export function worse(a: Severity, b: Severity): Severity {
  return SEVERITY_RANK[a] <= SEVERITY_RANK[b] ? a : b;
}
