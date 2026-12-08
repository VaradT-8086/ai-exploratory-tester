import type { Finding } from '../core/types.js';
import { pathOf } from '../core/url.js';
import type { PageEvents } from './attach.js';

const API_TYPES = new Set(['fetch', 'xhr']);
// Aborted requests are almost always our own doing: the crawler re-navigates the page between
// interactions, which cancels fetches still in flight. Not a bug in the app.
const ABORTED = 'net::ERR_ABORTED';

/** True for the fetch/xhr requests the API check covers. */
export function isApiRequest(resourceType: string): boolean {
  return API_TYPES.has(resourceType);
}

function during(action: string | undefined): string {
  return action === undefined ? 'during page load' : `during "${action}"`;
}

/**
 * CHK-2: every fetch/xhr response ≥ 400 and every failed fetch/xhr (except aborts) becomes an
 * `api-failure`, with method, URL, status and the action in progress. The crawler re-loads a page
 * between interactions, so the same call repeats; each distinct call is reported once per page,
 * keeping its first occurrence (the page-load one, if any).
 */
export function checkApi(events: PageEvents): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  const once = (key: string): boolean => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };

  for (const r of events.responses) {
    if (!isApiRequest(r.resourceType) || !once(`${r.method} ${r.url} ${r.status}`)) continue;
    out.push({
      type: 'api-failure',
      title: `API ${r.method} ${pathOf(r.url)} → ${r.status}`,
      message: `${r.method} ${pathOf(r.url)} returned HTTP ${r.status} ${during(r.action)}.`,
      evidence: {
        method: r.method,
        url: r.url,
        status: r.status,
        resourceType: r.resourceType,
        ...(r.action !== undefined && { action: r.action }),
      },
    });
  }
  for (const f of events.failedRequests) {
    if (!isApiRequest(f.resourceType) || f.errorText === ABORTED) continue;
    if (!once(`${f.method} ${f.url} ${f.errorText}`)) continue;
    out.push({
      type: 'api-failure',
      title: `API ${f.method} ${pathOf(f.url)} failed (${f.errorText})`,
      message: `${f.method} ${pathOf(f.url)} failed with ${f.errorText} ${during(f.action)}.`,
      evidence: {
        method: f.method,
        url: f.url,
        error: f.errorText,
        resourceType: f.resourceType,
        ...(f.action !== undefined && { action: f.action }),
      },
    });
  }
  return out;
}
