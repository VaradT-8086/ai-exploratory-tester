import { describe, expect, it } from 'vitest';
import {
  checkOutboundLinks,
  linkTargets,
  offScopeSkip,
  pool,
  probe,
  type TargetRules,
} from '../../../src/checks/links.js';

const O = 'http://localhost:3000';
const RULES: TargetRules = {
  scope: { allowedDomains: ['localhost'], includeRe: [/^\//], excludeRe: [/^\/admin/, /logout/] },
  denyRe: [/delete/i, /log ?out/i],
  iHavePermission: false,
};

/** A fake fetch: status per URL (and per method), records every call. */
function fakeFetch(
  statuses: Record<string, number | Error | { HEAD: number; GET: number }>,
  delayMs = 0,
) {
  const calls: { url: string; method: string }[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  // The checks always pass a string URL.
  const impl = (async (input: string, init?: RequestInit) => {
    const url = input;
    const method = init?.method ?? 'GET';
    calls.push({ url, method });
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const s = statuses[url] ?? 200;
      if (s instanceof Error) throw s;
      const status = typeof s === 'number' ? s : s[method as 'HEAD' | 'GET'];
      return new Response(method === 'HEAD' ? null : 'body', { status });
    } finally {
      inFlight--;
    }
  }) as typeof fetch;
  return { impl, calls, maxInFlight: () => maxInFlight };
}

describe('offScopeSkip', () => {
  it.each([
    [`${O}/products`, 'in scope'],
    ['mailto:a@b.c', 'not http'],
    ['javascript:void(0)', 'not http'],
    [`${O}/admin/users`, 'excluded'],
    [`${O}/account/delete`, 'in scope'], // the crawler applies the denylist to in-scope links
    ['http://127.0.0.1:4000/account/delete', 'denylist'],
    [`${O}/logout`, 'denylist'],
    ['https://github.com/x', 'other host'],
    ['http://127.0.0.1:4000/docs', null],
  ])('%s → %s', (url, why) => {
    expect(offScopeSkip(url, RULES)).toBe(why);
  });

  it('other hosts are allowed with --i-have-permission', () => {
    expect(offScopeSkip('https://github.com/x', { ...RULES, iHavePermission: true })).toBeNull();
  });
});

describe('linkTargets', () => {
  const visited = [
    { id: 'home', url: `${O}/` },
    { id: 'list', url: `${O}/products` },
  ];

  it('dedupes uncrawled URLs, keeps every referrer once, drops visited ones, sorts by URL', () => {
    const { targets } = linkTargets(
      [
        { url: `${O}/products/7`, parentId: 'list' },
        { url: `${O}/products/6`, parentId: 'list' },
        { url: `${O}/products/6`, parentId: 'home' },
        { url: `${O}/products/6`, parentId: 'list' },
        { url: `${O}/products`, parentId: 'home' }, // visited after all
      ],
      new Map(),
      visited,
      RULES,
    );
    expect(targets).toEqual([
      {
        url: `${O}/products/6`,
        referrers: [
          { pageId: 'list', url: `${O}/products` },
          { pageId: 'home', url: `${O}/` },
        ],
      },
      { url: `${O}/products/7`, referrers: [{ pageId: 'list', url: `${O}/products` }] },
    ]);
  });

  it('adds checkable off-scope links and reports the skipped ones with a reason', () => {
    const links = new Map([
      [
        'home',
        {
          url: `${O}/`,
          links: [
            `${O}/products`, // in scope: the crawler's job
            'https://github.com/owner/repo#readme',
            'http://127.0.0.1:4000/docs/',
            `${O}/admin`,
            'http://127.0.0.1:4000/account/delete',
            'mailto:hi@example.test',
            'not a url',
          ],
        },
      ],
    ]);
    const { targets, skipped } = linkTargets([], links, visited, RULES);
    expect(targets).toEqual([
      { url: 'http://127.0.0.1:4000/docs', referrers: [{ pageId: 'home', url: `${O}/` }] },
    ]);
    expect(skipped).toEqual([
      { url: 'http://127.0.0.1:4000/account/delete', reason: 'denylist' },
      { url: `${O}/admin`, reason: 'excluded' },
      { url: 'https://github.com/owner/repo', reason: 'other host' },
    ]);
  });

  it('includes other hosts when the run has --i-have-permission', () => {
    const links = new Map([['home', { url: `${O}/`, links: ['https://github.com/x'] }]]);
    const { targets } = linkTargets([], links, visited, { ...RULES, iHavePermission: true });
    expect(targets.map((t) => t.url)).toEqual(['https://github.com/x']);
  });
});

describe('probe', () => {
  it('uses HEAD, and GET when the server refuses HEAD (405 / 501)', async () => {
    const f = fakeFetch({
      [`${O}/a`]: 404,
      [`${O}/b`]: { HEAD: 405, GET: 200 },
      [`${O}/c`]: { HEAD: 501, GET: 500 },
    });
    expect(await probe(`${O}/a`, 5000, f.impl)).toEqual({
      url: `${O}/a`,
      method: 'HEAD',
      status: 404,
    });
    expect(await probe(`${O}/b`, 5000, f.impl)).toEqual({
      url: `${O}/b`,
      method: 'GET',
      status: 200,
    });
    expect(await probe(`${O}/c`, 5000, f.impl)).toEqual({
      url: `${O}/c`,
      method: 'GET',
      status: 500,
    });
    expect(f.calls.map((c) => c.method)).toEqual(['HEAD', 'HEAD', 'GET', 'HEAD', 'GET']);
  });

  it('turns network errors into an error string (the cause code when there is one)', async () => {
    const err = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const f = fakeFetch({ [`${O}/x`]: err });
    expect(await probe(`${O}/x`, 5000, f.impl)).toEqual({
      url: `${O}/x`,
      method: 'HEAD',
      error: 'ECONNREFUSED',
    });
  });

  it('times out', async () => {
    const f = fakeFetch({}, 200);
    // The fake ignores the signal, so emulate fetch's abort with a racing timeout error.
    const slow = (async (u: string, init?: RequestInit) => {
      await new Promise((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error)),
      );
      return f.impl(u, init);
    }) as typeof fetch;
    expect(await probe(`${O}/slow`, 20, slow)).toEqual({
      url: `${O}/slow`,
      method: 'HEAD',
      error: 'timeout after 20 ms',
    });
  });
});

describe('pool', () => {
  it('keeps at most `limit` in flight and returns results in input order', async () => {
    let inFlight = 0;
    let max = 0;
    const out = await pool([5, 1, 4, 2, 3, 1, 2, 5, 1], 4, async (n) => {
      inFlight++;
      max = Math.max(max, inFlight);
      await new Promise((r) => setTimeout(r, n * 3));
      inFlight--;
      return n * 10;
    });
    expect(max).toBe(4);
    expect(out).toEqual([50, 10, 40, 20, 30, 10, 20, 50, 10]);
  });
  it('handles an empty list', async () => {
    expect(await pool([], 4, () => Promise.resolve(1))).toEqual([]);
  });
});

describe('checkOutboundLinks', () => {
  const ref = (pageId: string, path: string) => ({ pageId, url: `${O}${path}` });

  it('probes each target once with concurrency 4 and reports broken ones per referrer', async () => {
    const f = fakeFetch({ [`${O}/products/7`]: 404, 'https://x.test/gone': 410 }, 10);
    const targets = [
      ...Array.from({ length: 8 }, (_, i) => ({ url: `${O}/ok/${i}`, referrers: [ref('a', '/')] })),
      { url: `${O}/products/7`, referrers: [ref('a', '/'), ref('b', '/products')] },
      { url: 'https://x.test/gone', referrers: [ref('b', '/products')] },
    ];
    const out = await checkOutboundLinks(targets, `${O}/`, { fetchImpl: f.impl });
    expect(f.calls).toHaveLength(10);
    expect(new Set(f.calls.map((c) => c.url)).size).toBe(10);
    expect(f.maxInFlight()).toBe(4);
    expect(out.map((o) => [o.pageId, o.finding.title])).toEqual([
      ['a', 'Broken link: /products/7 (HTTP 404)'],
      ['b', 'Broken link: /products/7 (HTTP 404)'],
      ['b', 'Broken link: https://x.test/gone (HTTP 410)'],
    ]);
    expect(out[0]?.finding).toMatchObject({
      type: 'broken-link',
      message: 'Link to /products/7 returned HTTP 404.',
      evidence: {
        url: `${O}/products/7`,
        method: 'HEAD',
        status: 404,
        referrers: [`${O}/`, `${O}/products`],
      },
    });
  });

  it('reports network errors as broken links', async () => {
    const f = fakeFetch({ [`${O}/down`]: new TypeError('fetch failed') });
    const out = await checkOutboundLinks([{ url: `${O}/down`, referrers: [ref('a', '/')] }], O, {
      fetchImpl: f.impl,
    });
    expect(out[0]?.finding).toMatchObject({
      title: 'Broken link: /down (fetch failed)',
      message: 'Link to /down failed: fetch failed.',
      evidence: { error: 'fetch failed' },
    });
  });

  it('returns nothing when every link is fine', async () => {
    const f = fakeFetch({});
    const out = await checkOutboundLinks([{ url: `${O}/a`, referrers: [ref('a', '/')] }], O, {
      fetchImpl: f.impl,
    });
    expect(out).toEqual([]);
  });
});
