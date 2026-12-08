import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { fetchRobots, isDisallowed, parseRobots } from '../../../src/crawler/robots.js';

describe('parseRobots', () => {
  it('keeps Disallow rules of the * group only', () => {
    const txt = [
      'User-agent: Googlebot',
      'Disallow: /google-only',
      '',
      'User-agent: *',
      'Disallow: /admin',
      'Disallow: /tmp/ # comment',
      'Allow: /admin/public',
      'Disallow:',
    ].join('\n');
    expect(parseRobots(txt)).toEqual(['/admin', '/tmp/']);
  });

  it('handles several user agents sharing one group', () => {
    const txt = 'User-agent: bot\nUser-agent: *\nDisallow: /x\nUser-agent: other\nDisallow: /y';
    expect(parseRobots(txt)).toEqual(['/x']);
  });

  it('is case-insensitive on field names and tolerates CRLF', () => {
    expect(parseRobots('USER-AGENT: *\r\nDISALLOW: /a\r\n')).toEqual(['/a']);
  });

  it('returns nothing for an empty or unrelated file', () => {
    expect(parseRobots('')).toEqual([]);
    expect(parseRobots('Sitemap: /s.xml')).toEqual([]);
  });
});

describe('isDisallowed', () => {
  it.each([
    ['/admin', ['/admin'], true],
    ['/admin/users', ['/admin'], true],
    ['/administrator', ['/admin/'], false],
    ['/products', ['/admin'], false],
    ['/search?q=x', ['/search?'], true],
    ['/a/b/secret.pdf', ['/*.pdf$'], true],
    ['/a/b/secret.pdf?x=1', ['/*.pdf$'], false],
    ['/private-area', ['/private*'], true],
    ['/anything', ['/'], true],
    ['/anything', [], false],
  ])('%s with %j → %s', (path, rules, expected) => {
    expect(isDisallowed(path, rules)).toBe(expected);
  });
});

describe('fetchRobots', () => {
  it('fetches and parses, and treats a 404 as no rules', async () => {
    const server = createServer((req, res) => {
      if (req.url === '/robots.txt' && req.headers.host?.startsWith('localhost')) {
        res.end('User-agent: *\nDisallow: /secret');
      } else res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, 'localhost', r));
    const { port } = server.address() as AddressInfo;
    expect(await fetchRobots(`http://localhost:${port}`)).toEqual(['/secret']);
    expect(await fetchRobots(`http://127.0.0.1:${port}`)).toEqual([]);
    await new Promise((r) => server.close(r));
  });

  it('treats a network error as no rules', async () => {
    expect(await fetchRobots('http://localhost:1', 500)).toEqual([]);
  });
});
