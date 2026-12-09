import { describe, expect, it } from 'vitest';
import {
  inScope,
  isSameDocumentHashRoute,
  pagePath,
  normalise,
  pathOf,
  patternOf,
  type ScopeRules,
} from '../../../src/core/url.js';

const BASE = 'http://localhost:3000/products/';

describe('normalise', () => {
  it.each([
    ['resolves a relative link against the base', '42', BASE, 'http://localhost:3000/products/42'],
    ['resolves a root-relative link', '/about', BASE, 'http://localhost:3000/about'],
    ['resolves dot segments', '../cart', BASE, 'http://localhost:3000/cart'],
    [
      'ignores the base for absolute URLs',
      'http://localhost:3000/x',
      'http://other.test/',
      'http://localhost:3000/x',
    ],
    [
      'resolves protocol-relative links',
      '//localhost:3000/a',
      'https://x.test/',
      'https://localhost:3000/a',
    ],
    [
      'lowercases the host',
      'http://LocalHost:3000/Products',
      undefined,
      'http://localhost:3000/Products',
    ],
    ['drops the fragment', '/about#team', BASE, 'http://localhost:3000/about'],
    ['keeps a hash route', '/#/login', BASE, 'http://localhost:3000/#/login'],
    ['keeps a hashbang route', '/#!/register', BASE, 'http://localhost:3000/#!/register'],
    ['drops an empty fragment', '/about#', BASE, 'http://localhost:3000/about'],
    ['drops a fragment that only looks like a path', '/a#x/y', BASE, 'http://localhost:3000/a'],
    [
      'drops utm_* params',
      '/s?utm_source=x&q=shoes&utm_medium=y',
      BASE,
      'http://localhost:3000/s?q=shoes',
    ],
    ['drops fbclid and gclid', '/s?fbclid=1&q=a&gclid=2', BASE, 'http://localhost:3000/s?q=a'],
    [
      'keeps params that only contain a tracking name',
      '/s?myutm_x=1&gclid2=2',
      BASE,
      'http://localhost:3000/s?gclid2=2&myutm_x=1',
    ],
    ['sorts params by key', '/p?page=2&b=1&a=3', BASE, 'http://localhost:3000/p?a=3&b=1&page=2'],
    [
      'keeps the order of repeated keys',
      '/p?t=b&a=1&t=a',
      BASE,
      'http://localhost:3000/p?a=1&t=b&t=a',
    ],
    ['removes the "?" when no params remain', '/p?utm_source=x', BASE, 'http://localhost:3000/p'],
    ['removes a bare trailing "?"', '/p?', BASE, 'http://localhost:3000/p'],
    ['removes the default http port', 'http://localhost:80/a', undefined, 'http://localhost/a'],
    ['removes the default https port', 'https://localhost:443/a', undefined, 'https://localhost/a'],
    ['keeps a non-default port', 'http://localhost:8080/a', undefined, 'http://localhost:8080/a'],
    ['strips the trailing slash', '/products/', BASE, 'http://localhost:3000/products'],
    ['strips repeated trailing slashes', '/products//', BASE, 'http://localhost:3000/products'],
    ['keeps the root slash', 'http://localhost:3000', undefined, 'http://localhost:3000/'],
    [
      'strips the trailing slash before a query',
      '/products/?page=2',
      BASE,
      'http://localhost:3000/products?page=2',
    ],
    [
      'converts IDN hosts to punycode',
      'http://BÜCHER.example/a',
      undefined,
      'http://xn--bcher-kva.example/a',
    ],
  ])('%s', (_name, input, base, expected) => {
    expect(normalise(input, base)).toBe(expected);
  });

  it('is idempotent', () => {
    const once = normalise('/Products/?utm_x=1&z=2&a=1#top', 'http://LOCALHOST:3000/');
    expect(normalise(once)).toBe(once);
  });

  it('gives the same key for equivalent URLs', () => {
    const a = normalise('http://localhost:3000/p/?b=2&a=1#x');
    const b = normalise('http://LOCALHOST:3000/p?a=1&utm_campaign=c&b=2');
    expect(a).toBe(b);
  });

  it('leaves non-web URLs untouched apart from parsing', () => {
    expect(normalise('mailto:Team@Example.com')).toBe('mailto:Team@Example.com');
  });

  it('throws on unparseable input', () => {
    expect(() => normalise('not a url')).toThrow(TypeError);
    expect(() => normalise('http://')).toThrow(TypeError);
  });
});

describe('pathOf', () => {
  it('returns path plus query without the fragment', () => {
    expect(pathOf('http://localhost:3000/search?q=a#r')).toBe('/search?q=a');
  });

  it('accepts path-only input', () => {
    expect(pathOf('/cart')).toBe('/cart');
  });
});

describe('inScope', () => {
  const scope: ScopeRules = {
    allowedDomains: ['localhost', '127.0.0.1'],
    includeRe: [/^\//],
    excludeRe: [/^\/admin/, /logout/],
  };

  it.each([
    ['an in-scope page', 'http://localhost:3000/products/1', true],
    ['https on an allowed host', 'https://localhost/a', true],
    ['another allowed host', 'http://127.0.0.1:3000/', true],
    ['an allowed host in upper case', 'http://LOCALHOST:3000/a', true],
    ['a host that is not allowed', 'http://example.com/a', false],
    ['a subdomain of an allowed host', 'http://api.localhost/a', false],
    ['an excluded path prefix', 'http://localhost:3000/admin/users', false],
    ['an exclude pattern anywhere in the path', 'http://localhost:3000/account/logout', false],
    ['an exclude pattern in the query', 'http://localhost:3000/a?action=logout', false],
    ['a mailto link', 'mailto:team@localhost', false],
    ['a tel link', 'tel:+15551234', false],
    ['a javascript link', 'javascript:void(0)', false],
    ['an ftp link', 'ftp://localhost/file', false],
    ['a relative URL (must be normalised first)', '/products', false],
    ['garbage', '%%%', false],
  ])('%s → %s', (_name, url, expected) => {
    expect(inScope(url, scope)).toBe(expected);
  });

  it('requires at least one include regex to match', () => {
    const narrow: ScopeRules = { ...scope, includeRe: [/^\/shop/, /^\/cart$/] };
    expect(inScope('http://localhost/shop/1', narrow)).toBe(true);
    expect(inScope('http://localhost/cart', narrow)).toBe(true);
    expect(inScope('http://localhost/about', narrow)).toBe(false);
  });

  it('rejects everything when no domains are allowed', () => {
    expect(inScope('http://localhost/', { ...scope, allowedDomains: [] })).toBe(false);
  });
});

describe('patternOf', () => {
  it.each([
    ['numeric segment', '/products/42', '/products/:id'],
    ['several numeric segments', '/orders/7/items/1003', '/orders/:id/items/:id'],
    ['uuid segment', '/u/3f2504e0-4f89-11d3-9a0c-0305e82c3301/edit', '/u/:id/edit'],
    ['upper-case uuid', '/u/3F2504E0-4F89-11D3-9A0C-0305E82C3301', '/u/:id'],
    ['16+ hex characters', '/blob/0123456789abcdef', '/blob/:id'],
    ['short hex word kept', '/coffee/cafe', '/coffee/cafe'],
    ['15 hex characters kept', '/blob/0123456789abcde', '/blob/0123456789abcde'],
    ['mixed alphanumeric slug kept', '/products/shoe-42', '/products/shoe-42'],
    ['query string dropped', '/products?page=3', '/products'],
    ['root', '/', '/'],
    ['trailing slash stripped', '/products/42/', '/products/:id'],
    ['absolute URL', 'http://localhost:3000/products/9?x=1#y', '/products/:id'],
    ['hash route kept', 'http://localhost:3001/#/login', '/#/login'],
    ['hash route ids and query', '/#/product/42?q=1', '/#/product/:id'],
    ['hashbang route', '/app#!/orders/7/', '/app#!/orders/:id'],
    ['hash route root', '/#/', '/#/'],
    ['in-page anchor dropped', '/faq#top', '/faq'],
    ['path-like anchor dropped', '/faq#x/y', '/faq'],
  ])('%s: %s → %s', (_name, input, expected) => {
    expect(patternOf(input)).toBe(expected);
  });

  it('gives each hash route of a hash-routed SPA its own pattern', () => {
    const urls = ['/#/login', '/#/register', '/#/search?q=apple', '/'];
    expect(urls.map(patternOf)).toEqual(['/#/login', '/#/register', '/#/search', '/']);
  });

  it('collapses paginated and ID URL spaces to one pattern', () => {
    const urls = ['/products/1', '/products/2', '/products/300'];
    expect(new Set(urls.map(patternOf))).toEqual(new Set(['/products/:id']));
  });
});

describe('isSameDocumentHashRoute', () => {
  it.each([
    ['http://h:3001/#/', 'http://h:3001/#/', true],
    ['http://h:3001/#/register', 'http://h:3001/#/login', true],
    ['http://h:3001/', 'http://h:3001/#/login', true],
    ['http://h/app#!/orders/7', 'http://h/app#!/orders', true],
    ['http://h:3001/#/', 'http://h:3001/x#/', false], // another path: a real navigation
    ['http://h:3001/?q=1#/', 'http://h:3001/#/', false], // another query
    ['http://h:3000/#/', 'http://h:3001/#/', false], // another origin
    ['http://h/a#top', 'http://h/a#main', false], // not a hash route
    ['http://h/a', 'http://h/a', false], // no fragment: goto reloads anyway
    ['not a url', 'http://h/#/', false],
  ])('%s → %s: %s', (current, target, expected) => {
    expect(isSameDocumentHashRoute(current, target)).toBe(expected);
  });
});

describe('pagePath (display only)', () => {
  it.each([
    ['http://localhost:3001/#/login', '/#/login'],
    ['http://localhost:3001/#!/orders/7', '/#!/orders/7'],
    ['http://localhost:3000/products?page=2', '/products?page=2'],
    ['http://localhost:3000/about#team', '/about'],
    ['http://localhost:3000/', '/'],
  ])('%s → %s', (url, expected) => {
    expect(pagePath(url)).toBe(expected);
  });
});
