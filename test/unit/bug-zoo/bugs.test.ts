import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUGS, enabledIds, on, parseBugs } from '../../../bug-zoo/bugs.js';

interface AnswerKey {
  bugs: {
    id: string;
    slug: string;
    phase: number;
    description: string;
    match: {
      type: string | string[];
      urlPattern?: string;
      messageIncludes?: string;
      axeRule?: string;
    };
  }[];
  expectedNoise: unknown[];
}

const key = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../../bug-zoo/bugs.json'), 'utf8'),
) as AnswerKey;

const ALL = Array.from({ length: 14 }, (_, i) => `B${String(i + 1).padStart(2, '0')}`);

describe('bugs.json answer key', () => {
  it('lists B01–B14 in order with unique slugs', () => {
    expect(key.bugs.map((b) => b.id)).toEqual(ALL);
    expect(new Set(key.bugs.map((b) => b.slug)).size).toBe(14);
  });

  it('marks B01–B10 as phase 2 and B11–B14 as phase 3', () => {
    for (const b of key.bugs) expect(b.phase).toBe(Number(b.id.slice(1)) <= 10 ? 2 : 3);
  });

  it('gives every bug a match rule with a type and at least one locator', () => {
    for (const b of key.bugs) {
      expect(b.match.type, b.id).toBeTruthy();
      expect(b.match.urlPattern ?? b.match.axeRule, b.id).toBeTruthy();
    }
  });

  it('uses the slugs from WORKFLOW section 13', () => {
    expect(key.bugs.map((b) => b.slug)).toEqual([
      'broken-footer-link',
      'products-page3-500',
      'reviews-api-500',
      'cart-typeerror',
      'slow-search',
      'img-no-alt',
      'contact-no-labels',
      'low-contrast-button',
      'hidden-menu-404',
      'spa-orders-rejection',
      'signup-empty-password',
      'signup-long-name-500',
      'contact-emoji-stack',
      'checkout-negative-qty',
    ]);
  });

  it('has an empty expectedNoise list (items need a reason)', () => {
    expect(key.expectedNoise).toEqual([]);
  });

  it('is what bugs.js loads', () => {
    expect(BUGS).toEqual(key.bugs.map(({ id, slug }) => ({ id, slug })));
  });
});

describe('parseBugs', () => {
  it.each([
    ['unset', undefined, ALL],
    ['empty', '', ALL],
    ['all', 'all', ALL],
    ['ALL (any case)', 'ALL', ALL],
    ['none', 'none', []],
    ['a list of IDs', 'B01,B03', ['B01', 'B03']],
    ['slugs', 'slow-search,img-no-alt', ['B05', 'B06']],
    ['mixed case and spaces', ' b02 , Cart-TypeError ', ['B02', 'B04']],
    ['trailing comma', 'B01,', ['B01']],
  ])('%s', (_name, value, expected) => {
    expect([...parseBugs(value)].sort()).toEqual(expected);
  });

  it('rejects unknown bugs with the list of known ones', () => {
    expect(() => parseBugs('B99')).toThrow(
      /Unknown bug "B99"\. Known bugs: B01 \(broken-footer-link\)/,
    );
  });
});

describe('on / enabledIds', () => {
  const set = parseBugs('B02,img-no-alt');

  it('accepts IDs and slugs', () => {
    expect(on('B02', set)).toBe(true);
    expect(on('products-page3-500', set)).toBe(true);
    expect(on('B06', set)).toBe(true);
    expect(on('B01', set)).toBe(false);
  });

  it('throws on a typo instead of silently returning false', () => {
    expect(() => on('B2', set)).toThrow(/Unknown bug/);
  });

  it('lists enabled IDs in answer-key order', () => {
    expect(enabledIds(parseBugs('B06,B02'))).toEqual(['B02', 'B06']);
    expect(enabledIds(parseBugs('none'))).toEqual([]);
  });
});
