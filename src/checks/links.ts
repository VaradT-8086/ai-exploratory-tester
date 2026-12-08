import type { Page } from 'playwright';
import type { Finding } from '../core/types.js';
import { inScope, isLocalTarget, normalise, pathOf, type ScopeRules } from '../core/url.js';

/** CHK-1 (document): the visit's own navigation response ≥ 400 becomes `http-error`. */
export function checkDocument(record: { url: string; status: number }): Finding[] {
  if (record.status < 400) return [];
  const path = pathOf(record.url);
  return [
    {
      type: 'http-error',
      title: `HTTP ${record.status} on ${path}`,
      message: `GET ${path} returned HTTP ${record.status}.`,
      evidence: { method: 'GET', url: record.url, status: record.status },
    },
  ];
}

/** Every `a[href]` on the page, resolved to an absolute URL (hidden ones included). */
export async function pageLinks(page: Page): Promise<string[]> {
  return page.$$eval('a[href]', (as) => as.map((a) => (a as HTMLAnchorElement).href));
}

/** A page that links to a URL. */
export interface Referrer {
  pageId: string;
  url: string;
}

/** A URL to probe, with every page that links to it (in visit order). */
export interface LinkTarget {
  url: string;
  referrers: Referrer[];
}

export interface TargetRules {
  scope: ScopeRules;
  denyRe: readonly RegExp[];
  /** `--i-have-permission`: other (non-local) hosts may be requested. */
  iHavePermission: boolean;
}

/** Why an off-scope link is not probed, or null if it is. */
export function offScopeSkip(url: string, rules: TargetRules): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'unparseable';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'not http';
  if (inScope(u.href, rules.scope)) return 'in scope';
  // A GET can be destructive (`/account/delete`), so the denylist applies to links too.
  if (rules.denyRe.some((re) => re.test(u.href))) return 'denylist';
  // Same host but excluded or not included: the user asked us to stay away from it.
  const host = u.hostname.toLowerCase();
  if (rules.scope.allowedDomains.some((d) => d.toLowerCase() === host)) return 'excluded';
  if (!isLocalTarget(u.href) && !rules.iHavePermission) return 'other host';
  return null;
}

/**
 * The URLs to probe, deduped across the whole run and sorted by URL: in-scope URLs the crawler
 * found but didn't visit because of a limit (`uncrawled`), plus off-scope links that pass
 * `offScopeSkip`. Returns the skipped off-scope links too, for debug logging.
 */
export function linkTargets(
  uncrawled: readonly { url: string; parentId?: string }[],
  pageLinksById: ReadonlyMap<string, { url: string; links: readonly string[] }>,
  visited: readonly { id: string; url: string }[],
  rules: TargetRules,
): { targets: LinkTarget[]; skipped: { url: string; reason: string }[] } {
  const pageUrl = new Map(visited.map((p) => [p.id, p.url]));
  const visitedUrls = new Set(visited.map((p) => p.url));
  const byUrl = new Map<string, Referrer[]>();
  const add = (url: string, ref: Referrer | undefined): void => {
    const refs = byUrl.get(url) ?? [];
    if (ref && !refs.some((r) => r.pageId === ref.pageId)) refs.push(ref);
    byUrl.set(url, refs);
  };

  for (const s of uncrawled) {
    if (visitedUrls.has(s.url)) continue;
    const from = s.parentId !== undefined ? pageUrl.get(s.parentId) : undefined;
    add(
      s.url,
      from !== undefined && s.parentId !== undefined
        ? { pageId: s.parentId, url: from }
        : undefined,
    );
  }

  const skipped = new Map<string, string>();
  for (const [pageId, { url: from, links }] of pageLinksById) {
    for (const raw of links) {
      let url: string;
      try {
        url = normalise(raw);
      } catch {
        continue;
      }
      const why = offScopeSkip(url, rules);
      if (why === 'in scope' || why === 'not http' || why === 'unparseable') continue;
      if (why !== null) skipped.set(url, why);
      else add(url, { pageId, url: from });
    }
  }

  const byKey = <T>(m: Map<string, T>) =>
    [...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    targets: byKey(byUrl).map(([url, referrers]) => ({ url, referrers })),
    skipped: byKey(skipped).map(([url, reason]) => ({ url, reason })),
  };
}

/** Outcome of probing one URL: a status, or an error (network failure, timeout). */
export interface LinkProbe {
  url: string;
  method: 'HEAD' | 'GET';
  status?: number;
  error?: string;
}

export interface ProbeOptions {
  concurrency?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function errorText(err: unknown, timeoutMs: number): string {
  const e = err as Error & { cause?: { code?: string; message?: string } };
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return `timeout after ${timeoutMs} ms`;
  return e.cause?.code ?? e.cause?.message ?? e.message;
}

/** `HEAD` the URL, falling back to `GET` when the server doesn't allow HEAD (405/501). */
export async function probe(
  url: string,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<LinkProbe> {
  let method: LinkProbe['method'] = 'HEAD';
  try {
    const init = () => ({ redirect: 'follow' as const, signal: AbortSignal.timeout(timeoutMs) });
    let res = await fetchImpl(url, { method, ...init() });
    if (res.status === 405 || res.status === 501) {
      method = 'GET';
      res = await fetchImpl(url, { method, ...init() });
      await res.body?.cancel().catch(() => undefined);
    }
    return { url, method, status: res.status };
  } catch (err) {
    return { url, method, error: errorText(err, timeoutMs) };
  }
}

/** Run `fn` over `items` with at most `limit` in flight; results keep the input order. */
export async function pool<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * CHK-1 (links): probe each target once (concurrency 4, 5 s timeout by default). A status ≥ 400,
 * a network error or a timeout becomes a `broken-link` finding for every referring page.
 */
export async function checkOutboundLinks(
  targets: readonly LinkTarget[],
  baseURL: string,
  opts: ProbeOptions = {},
): Promise<{ pageId: string; finding: Finding }[]> {
  const { concurrency = 4, timeoutMs = 5000, fetchImpl = fetch } = opts;
  const probes = await pool(targets, concurrency, (t) => probe(t.url, timeoutMs, fetchImpl));
  const origin = new URL(baseURL).origin;
  const out: { pageId: string; finding: Finding }[] = [];
  probes.forEach((p, i) => {
    const target = targets[i];
    if (!target || (p.status !== undefined && p.status < 400)) return;
    const shown = new URL(p.url).origin === origin ? pathOf(p.url) : p.url;
    const what = p.status !== undefined ? `HTTP ${p.status}` : p.error;
    const finding: Finding = {
      type: 'broken-link',
      title: `Broken link: ${shown} (${what})`,
      message: `Link to ${shown} ${p.status !== undefined ? 'returned' : 'failed:'} ${what}.`,
      evidence: {
        url: p.url,
        method: p.method,
        ...(p.status !== undefined ? { status: p.status } : { error: p.error }),
        referrers: target.referrers.map((r) => r.url),
      },
    };
    for (const r of target.referrers) out.push({ pageId: r.pageId, finding });
  });
  return out;
}
