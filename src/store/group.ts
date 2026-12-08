import { shortHash } from '../core/hash.js';
import type { Finding } from '../core/types.js';
import { patternOf } from '../core/url.js';

const FULL_URL = /\bhttps?:\/\/[^\s'"()<>]+/g;
const QUERY = /(\/[^\s?'"()<>]*)\?[^\s'"()<>]*/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const LONG_HEX = /\b(?=[0-9a-f]*\d)[0-9a-f]{8,}\b/gi;
const DIGITS = /\d+/g;

/**
 * A message with its run-specific parts removed, so the same problem on different pages or runs
 * compares equal: full URLs → their route pattern (origin, port and query dropped), query strings
 * dropped from paths, UUIDs and long hex runs → `:id`, other numbers → `#`.
 */
export function normaliseMessage(message: string): string {
  return message
    .replace(FULL_URL, (u) => patternOf(u))
    .replace(QUERY, '$1')
    .replace(UUID, ':id')
    .replace(LONG_HEX, ':id')
    .replace(DIGITS, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const pattern = (v: unknown): string => {
  const s = str(v);
  if (s === undefined) return '';
  try {
    return patternOf(s);
  } catch {
    return s;
  }
};

/**
 * The part of the fingerprint that the message alone doesn't capture:
 * - `a11y`: the axe rule id (one issue per rule, across pages);
 * - `http-error` / `broken-link` / `api-failure`: method, route pattern and status (a 404 and a
 *   500 on the same route are different bugs);
 * - `slow-page`: the page's route pattern;
 * - `page-exception`: the script the top stack frame is in (the same message from `app.js` and
 *   from `spa.js` is two bugs);
 * - `console-error`: the route pattern of the source URL.
 */
export function fingerprintKey(f: Pick<Finding, 'type' | 'evidence'>): string {
  const e = f.evidence;
  switch (f.type) {
    case 'a11y':
      return str(e.ruleId) ?? '';
    case 'http-error':
    case 'broken-link':
    case 'api-failure': {
      const outcome = typeof e.status === 'number' ? String(e.status) : (str(e.error) ?? '');
      return `${str(e.method) ?? ''} ${pattern(e.url)} ${outcome}`;
    }
    case 'slow-page':
      return pattern(e.url);
    case 'page-exception':
      return pattern(e.source);
    case 'console-error':
      return pattern(e.url);
    default:
      return '';
  }
}

/** CHK-7 fingerprint: `type | normalised message | key`. Findings with equal fingerprints merge. */
export function fingerprint(f: Pick<Finding, 'type' | 'message' | 'evidence'>): string {
  return `${f.type}|${normaliseMessage(f.message)}|${fingerprintKey(f)}`;
}

/** Issue id (section 5): built from type, the first page it was seen on, and the fingerprint. */
export function issueId(type: string, pageId: string, fp: string): string {
  return shortHash(`${type}|${pageId}|${fp}`);
}
