import { describe, expect, it } from 'vitest';
import type { Finding, IssueType, Severity } from '../../../src/core/types.js';
import { SEVERITY_RULES, severityOf, worse } from '../../../src/store/severity.js';

const f = (type: IssueType, evidence: Record<string, unknown> = {}): Finding => ({
  type,
  title: 't',
  message: 'm',
  evidence,
});

describe('severityOf (M-06 classification table)', () => {
  it.each<[string, Finding, Severity]>([
    ['document 500', f('http-error', { status: 500 }), 'critical'],
    ['document 503', f('http-error', { status: 503 }), 'critical'],
    ['document 404', f('http-error', { status: 404 }), 'major'],
    ['document 400', f('http-error', { status: 400 }), 'major'],
    ['broken link 404', f('broken-link', { status: 404 }), 'major'],
    ['broken link network error', f('broken-link', { error: 'ECONNREFUSED' }), 'major'],
    ['API 500 on page load', f('api-failure', { status: 500 }), 'critical'],
    ['API 500 during a click', f('api-failure', { status: 500, action: 'menu: More' }), 'major'],
    ['API 404 on page load', f('api-failure', { status: 404 }), 'major'],
    ['API request failed', f('api-failure', { error: 'net::ERR_FAILED' }), 'major'],
    ['page exception', f('page-exception'), 'critical'],
    ['console error', f('console-error'), 'minor'],
    ['slow page', f('slow-page', { loadMs: 4000 }), 'minor'],
    ['axe critical', f('a11y', { impact: 'critical' }), 'major'],
    ['axe serious', f('a11y', { impact: 'serious' }), 'major'],
    ['axe moderate', f('a11y', { impact: 'moderate' }), 'minor'],
    ['axe minor', f('a11y', { impact: 'minor' }), 'minor'],
    ['axe unknown impact', f('a11y', { impact: 'unknown' }), 'minor'],
    ['form crash', f('form-unexpected', { category: 'crash' }), 'critical'],
    ['form accepted invalid', f('form-unexpected', { category: 'accepted-invalid' }), 'major'],
    ['llm error', f('llm-error'), 'major'],
  ])('%s → %s', (_name, finding, severity) => {
    expect(severityOf(finding)).toBe(severity);
  });

  it('has a rule for every issue type', () => {
    expect(Object.keys(SEVERITY_RULES).sort()).toEqual(
      [
        'a11y',
        'api-failure',
        'broken-link',
        'console-error',
        'form-unexpected',
        'http-error',
        'llm-error',
        'page-exception',
        'slow-page',
      ].sort(),
    );
  });
});

describe('worse', () => {
  it.each<[Severity, Severity, Severity]>([
    ['critical', 'minor', 'critical'],
    ['minor', 'critical', 'critical'],
    ['major', 'minor', 'major'],
    ['minor', 'minor', 'minor'],
  ])('%s vs %s → %s', (a, b, w) => {
    expect(worse(a, b)).toBe(w);
  });
});
