import { describe, expect, it } from 'vitest';
import { fromAxe } from '../../../src/checks/a11y.js';
import type { Finding } from '../../../src/core/types.js';
import {
  fingerprint,
  fingerprintKey,
  issueId,
  normaliseMessage,
} from '../../../src/store/group.js';

describe('normaliseMessage', () => {
  it.each([
    [
      'GET /api/reviews/2 returned HTTP 500 during page load.',
      'GET /api/reviews/# returned HTTP # during page load.',
    ],
    ['GET /products?page=3 returned HTTP 500.', 'GET /products returned HTTP #.'],
    ['Failed at http://localhost:41234/js/app.js:102:48', 'Failed at /js/app.js:#:#'],
    ['Failed at http://localhost:41234/js/app.js?v=9:102:48', 'Failed at /js/app.js'],
    ['see http://localhost:3000/products/7 now', 'see /products/:id now'],
    ['order 1f2e3d4c5b6a7980 missing', 'order :id missing'],
    ['user 123e4567-e89b-12d3-a456-426614174000 gone', 'user :id gone'],
    ['deadbeefcafe has no digit-free exemption', 'deadbeefcafe has no digit-free exemption'],
    [
      "TypeError: Cannot read properties of undefined (reading 'map')",
      "TypeError: Cannot read properties of undefined (reading 'map')",
    ],
    ['  many   spaces\nand lines ', 'many spaces and lines'],
  ])('%s', (input, out) => {
    expect(normaliseMessage(input)).toBe(out);
  });
});

const f = (type: Finding['type'], message: string, evidence: Record<string, unknown>): Finding => ({
  type,
  title: message,
  message,
  evidence,
});

describe('fingerprint', () => {
  it('groups the same API failure across products and across runs on different ports', () => {
    const a = f('api-failure', 'GET /api/reviews/1 returned HTTP 500 during page load.', {
      method: 'GET',
      url: 'http://localhost:3000/api/reviews/1',
      status: 500,
    });
    const b = f('api-failure', 'GET /api/reviews/4 returned HTTP 500 during page load.', {
      method: 'GET',
      url: 'http://localhost:41234/api/reviews/4',
      status: 500,
    });
    expect(fingerprint(a)).toBe(fingerprint(b));
    expect(fingerprint(a)).toBe(
      'api-failure|GET /api/reviews/# returned HTTP # during page load.|GET /api/reviews/:id 500',
    );
  });

  it('keeps a 404 and a 500 on the same route apart', () => {
    const mk = (status: number) =>
      f('http-error', `GET /x returned HTTP ${status}.`, {
        method: 'GET',
        url: 'http://h/x',
        status,
      });
    expect(fingerprint(mk(404))).not.toBe(fingerprint(mk(500)));
  });

  it('keeps /about-us and /press 404s apart, and merges ?page=3 with ?page=4', () => {
    const doc = (p: string) =>
      f('http-error', `GET ${p} returned HTTP 404.`, {
        method: 'GET',
        url: `http://h${p}`,
        status: 404,
      });
    expect(fingerprint(doc('/about-us'))).not.toBe(fingerprint(doc('/press')));
    expect(fingerprint(doc('/products?page=3'))).toBe(fingerprint(doc('/products?page=4')));
  });

  it('keeps the same exception message apart when it comes from different scripts (B04 vs B10)', () => {
    const msg = "TypeError: Cannot read properties of undefined (reading 'map')";
    const cart = f('page-exception', msg, { source: 'http://h/js/app.js' });
    const orders = f('page-exception', msg, { source: 'http://h/js/spa.js' });
    const ordersAgain = f('page-exception', msg, {
      source: 'http://h:9/js/spa.js',
      action: 'tab: Orders',
    });
    expect(fingerprint(cart)).not.toBe(fingerprint(orders));
    expect(fingerprint(orders)).toBe(fingerprint(ordersAgain));
  });

  it('groups a11y by rule id across pages', () => {
    const img = (n: number) =>
      f('a11y', `Images must have alternative text (elements affected: ${n}).`, {
        ruleId: 'image-alt',
      });
    expect(fingerprint(img(1))).toBe(fingerprint(img(4)));
    expect(fingerprint(img(1))).not.toBe(
      fingerprint(
        f('a11y', 'Images must have alternative text (elements affected: 1).', { ruleId: 'label' }),
      ),
    );
  });

  it('groups real axe findings for 1 and 4 failing nodes (no plural in the message)', () => {
    const v = (n: number) =>
      fromAxe([
        {
          id: 'image-alt',
          impact: 'critical',
          help: 'Images must have alternative text',
          helpUrl: 'u',
          nodes: Array.from({ length: n }, () => ({ target: ['img'] })),
        },
      ])[0]!;
    expect(fingerprint(v(1))).toBe(fingerprint(v(4)));
  });

  it.each<[Finding, string]>([
    [f('slow-page', '', { url: 'http://h/products/3' }), '/products/:id'],
    [f('console-error', '', { url: 'http://h/img/1.png' }), '/img/1.png'],
    [f('console-error', '', {}), ''],
    [
      f('broken-link', '', { method: 'HEAD', url: 'https://x.test/a?b=1', error: 'ECONNREFUSED' }),
      'HEAD /a ECONNREFUSED',
    ],
    [f('page-exception', '', {}), ''],
    [f('form-unexpected', '', { set: 'x' }), ''],
  ])('key %#', (finding, key) => {
    expect(fingerprintKey(finding)).toBe(key);
  });
});

describe('issueId', () => {
  it('is 12 hex characters and depends on type, page and fingerprint', () => {
    const id = issueId('a11y', 'p1', 'fp');
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expect(issueId('a11y', 'p1', 'fp')).toBe(id);
    expect(issueId('a11y', 'p2', 'fp')).not.toBe(id);
    expect(issueId('a11y', 'p1', 'fp2')).not.toBe(id);
  });
});
