import { describe, expect, it } from 'vitest';
import {
  BLOCKED_ERROR,
  hostBlockArgs,
  isBlockedRequest,
  isLocalOnlyScope,
} from '../../../src/core/netguard.js';

const RULE =
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE [::1]';

describe('isLocalOnlyScope / hostBlockArgs', () => {
  it.each([
    [['localhost'], true],
    [['LOCALHOST', '127.0.0.1'], true],
    [['[::1]'], true],
    [['localhost', 'juice-shop.example'], false], // a non-local domain (--i-have-permission)
    [['other.localhost'], false], // not one of the three local hosts
    [[], false],
  ])('%j → %s', (domains, local) => {
    expect(isLocalOnlyScope(domains)).toBe(local);
    expect(hostBlockArgs(domains)).toEqual(local ? [RULE] : []);
  });
});

describe('isBlockedRequest', () => {
  const local = ['localhost'];
  it('is a resolver failure to a host outside a local-only scope', () => {
    expect(isBlockedRequest('https://github.com/x', BLOCKED_ERROR, local)).toBe(true);
    expect(isBlockedRequest('http://10.1.2.3/', BLOCKED_ERROR, local)).toBe(true); // IP literal
    expect(isBlockedRequest('http://other.localhost:9/a', BLOCKED_ERROR, local)).toBe(true);
  });
  it('is not an allowed host, another error, a non-local scope or a bad URL', () => {
    expect(isBlockedRequest('http://localhost:3000/api', BLOCKED_ERROR, local)).toBe(false);
    expect(isBlockedRequest('https://github.com/x', 'net::ERR_CONNECTION_REFUSED', local)).toBe(
      false,
    );
    expect(isBlockedRequest('https://github.com/x', undefined, local)).toBe(false);
    expect(
      isBlockedRequest('https://github.com/x', BLOCKED_ERROR, ['localhost', 'github.com']),
    ).toBe(false);
    expect(isBlockedRequest('not a url', BLOCKED_ERROR, local)).toBe(false);
  });
});
