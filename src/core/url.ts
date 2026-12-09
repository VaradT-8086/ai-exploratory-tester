/** Scope rules with regexes compiled once at config load (see `ResolvedConfig.scope`). */
export interface ScopeRules {
  allowedDomains: readonly string[];
  includeRe: readonly RegExp[];
  excludeRe: readonly RegExp[];
}

const TRACKING_PARAM = /^utm_|^fbclid$|^gclid$/;
const WEB_PROTOCOLS = new Set(['http:', 'https:']);
const ID_SEGMENT = [
  /^\d+$/,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[0-9a-f]{16,}$/i,
];
// Only used to parse path-only input; never appears in output.
const PLACEHOLDER_ORIGIN = 'http://placeholder.invalid';

function stripTrailingSlash(pathname: string): string {
  if (pathname.length <= 1) return pathname;
  const stripped = pathname.replace(/\/+$/, '');
  return stripped === '' ? '/' : stripped;
}

/** True for a fragment that is a client-side route (`#/x`, `#!/x`), not an in-page anchor. */
export function isHashRoute(hash: string): boolean {
  return /^#!?\//.test(hash);
}

/**
 * Whether `goto(target)` from `current` stays in the same document while landing on a hash route
 * (`#/x`, `#!/x`): only the fragment differs, or nothing. Such a goto is not a reload, so state
 * the app keeps outside its router (an open overlay, a snackbar) survives it.
 */
export function isSameDocumentHashRoute(current: string, target: string): boolean {
  let a: URL;
  let b: URL;
  try {
    a = new URL(current);
    b = new URL(target);
  } catch {
    return false;
  }
  if (!isHashRoute(b.hash)) return false;
  a.hash = '';
  b.hash = '';
  return a.href === b.href;
}

/**
 * Canonical form of a URL, used as the crawl dedupe key. Throws `TypeError` for unparseable
 * input. Non-web URLs (mailto:, tel:, ...) are returned parsed but otherwise untouched.
 */
export function normalise(url: string, base?: string): string {
  const u = new URL(url, base);
  if (!WEB_PROTOCOLS.has(u.protocol)) return u.href;

  // WHATWG URL already lowercases the host, punycodes IDNs and drops default ports.
  // A hash route (`#/login`, `#!/login`) is a page of a hash-routed SPA, so it stays; any other
  // fragment (`#main`, `#reviews`) is the same page and is dropped.
  if (!isHashRoute(u.hash)) u.hash = '';
  const params = new URLSearchParams(
    [...u.searchParams].filter(([key]) => !TRACKING_PARAM.test(key)),
  );
  params.sort(); // stable: keeps the relative order of repeated keys
  u.search = params.toString(); // '' also drops a bare trailing '?'
  u.pathname = stripTrailingSlash(u.pathname);
  return u.href;
}

/** Path plus query string (no fragment) of an absolute or path-only URL; matched by scope regexes. */
export function pathOf(url: string): string {
  const u = new URL(url, PLACEHOLDER_ORIGIN);
  return `${u.pathname}${u.search}`;
}

/**
 * How a page is shown to people (site map, report): path + query, plus the fragment when it is a
 * client-side route (`/#/login`), so hash-routed pages don't all read `/`. Display only: scope
 * rules keep matching `pathOf`.
 */
export function pagePath(url: string): string {
  const u = new URL(url, PLACEHOLDER_ORIGIN);
  return `${u.pathname}${u.search}${isHashRoute(u.hash) ? u.hash : ''}`;
}

/** True if the URL is http(s), on an allowed host, matches an include regex and no exclude regex. */
export function inScope(url: string, scope: ScopeRules): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (!WEB_PROTOCOLS.has(u.protocol)) return false;
  const host = u.hostname.toLowerCase();
  if (!scope.allowedDomains.some((d) => d.toLowerCase() === host)) return false;
  const path = `${u.pathname}${u.search}`;
  if (!scope.includeRe.some((re) => re.test(path))) return false;
  return !scope.excludeRe.some((re) => re.test(path));
}

/**
 * Route pattern of a URL: numeric, UUID and long-hex path segments become `:id`, and the query
 * string is dropped. `/products/42?x=1` → `/products/:id`. A hash route keeps its route, with the
 * same rules: `/#/product/42?q=1` → `/#/product/:id` (other fragments are dropped).
 */
export function patternOf(url: string): string {
  const { pathname, hash } = new URL(url, PLACEHOLDER_ORIGIN);
  const pattern = stripTrailingSlash(idSegments(pathname));
  if (!isHashRoute(hash)) return pattern;
  const route = hash.replace(/^#!?/, '').split('?')[0] ?? '';
  const prefix = hash.startsWith('#!') ? '#!' : '#';
  return `${pattern}${prefix}${stripTrailingSlash(idSegments(route))}`;
}

function idSegments(pathname: string): string {
  return pathname
    .split('/')
    .map((seg) => (seg !== '' && ID_SEGMENT.some((re) => re.test(seg)) ? ':id' : seg))
    .join('/');
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** True if the URL's host is localhost, 127.0.0.1 or ::1 (NF-4 safety gate). */
export function isLocalTarget(url: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}
