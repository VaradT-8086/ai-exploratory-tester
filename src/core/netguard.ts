// Network-level scope guard for the browsers we launch (crawler, Playwright MCP, generated tests).
// The crawler checks scope on a URL before it navigates, but a redirect, a sub-resource or a
// popup can still take the browser to another host. When every allowed domain is local, Chromium
// is started with a host-resolver rule that makes every other host fail to resolve, IP literals
// included. Scopes with a non-local domain (only possible with --i-have-permission) are unchanged.

/** The hosts the rule lets through. `URL.hostname` spells IPv6 loopback `[::1]`. */
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'] as const;

/** What Chromium reports for a request to a host the rule blocked. */
export const BLOCKED_ERROR = 'net::ERR_NAME_NOT_RESOLVED';

/** Label used in logs, results.json and form evidence. */
export const BLOCKED_LABEL = 'blocked by scope';

const isLocalHost = (host: string): boolean =>
  (LOCAL_HOSTS as readonly string[]).includes(host.toLowerCase());

/** True when the browser is limited to local hosts: every allowed domain is local. */
export function isLocalOnlyScope(allowedDomains: readonly string[]): boolean {
  return allowedDomains.length > 0 && allowedDomains.every(isLocalHost);
}

/** Chromium arguments for a scope: the host-resolver rule for local-only scopes, else none. */
export function hostBlockArgs(allowedDomains: readonly string[]): string[] {
  if (!isLocalOnlyScope(allowedDomains)) return [];
  const exclude = LOCAL_HOSTS.map((h) => `EXCLUDE ${h}`).join(', ');
  return [`--host-resolver-rules=MAP * ~NOTFOUND, ${exclude}`];
}

/**
 * True when a failed request was stopped by the guard rather than by the app: the scope is
 * local-only, the error is the resolver's, and the host is not an allowed domain.
 */
export function isBlockedRequest(
  url: string,
  errorText: string | undefined,
  allowedDomains: readonly string[],
): boolean {
  if (!isLocalOnlyScope(allowedDomains) || !errorText?.includes(BLOCKED_ERROR)) return false;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return !allowedDomains.some((d) => d.toLowerCase() === host);
}
