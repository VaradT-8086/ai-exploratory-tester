import { describe, expect, it } from 'vitest';
import {
  CrawlQueue,
  capPattern,
  dedupeKey,
  type QueueItem,
  type QueueLimits,
} from '../../../src/crawler/queue.js';

const O = 'http://localhost:3000';
const LIMITS: QueueLimits = { maxDepth: 3, maxPages: 50, maxPerPattern: 5 };

const item = (path: string, depth = 1, extra: Partial<QueueItem> = {}): QueueItem => ({
  url: `${O}${path}`,
  depth,
  reachedBy: { kind: 'link', label: path },
  ...extra,
});

const drain = (q: CrawlQueue): string[] => {
  const out: string[] = [];
  for (let i = q.next(); i; i = q.next()) out.push(new URL(i.url).pathname + new URL(i.url).search);
  return out;
};

describe('dedupeKey', () => {
  it('is the normalised URL', () => {
    expect(dedupeKey(`${O}/a/?utm_source=x#top`)).toBe(`${O}/a`);
  });
  it('appends the state key when given', () => {
    // A hash route is part of the normalised URL (Task 3.14); the state key still comes after it.
    expect(dedupeKey(`${O}/#/login`, 'abc')).toBe(`${O}/#/login|abc`);
    expect(dedupeKey(`${O}/#top`, 'abc')).toBe(`${O}/|abc`);
  });
  it('treats an empty state key as none', () => {
    expect(dedupeKey(`${O}/a`, '')).toBe(`${O}/a`);
  });
});

describe('capPattern', () => {
  it('uses patternOf for normal URLs (query dropped)', () => {
    expect(capPattern(`${O}/products/42`)).toBe('/products/:id');
    expect(capPattern(`${O}/products?page=3`)).toBe('/products');
  });
  it('gives hash routes their own pattern', () => {
    expect(capPattern(`${O}/#/product/7`)).toBe('/#/product/:id');
    expect(capPattern(`${O}/#/login`)).toBe('/#/login');
    expect(capPattern(`${O}/#section`)).toBe('/');
  });
});

describe('CrawlQueue', () => {
  it('is FIFO', () => {
    const q = new CrawlQueue(LIMITS);
    q.push(item('/b'));
    q.push(item('/a'));
    q.push(item('/c'));
    expect(drain(q)).toEqual(['/b', '/a', '/c']);
    expect(q.next()).toBeUndefined();
  });

  it('dedupes on the normalised URL', () => {
    const q = new CrawlQueue(LIMITS);
    expect(q.push(item('/a'))).toBe(true);
    expect(q.push(item('/a/'))).toBe(false);
    expect(q.push(item('/a#frag'))).toBe(false);
    expect(q.push(item('/a?utm_campaign=z'))).toBe(false);
    expect(q.push(item('/a?y=2&x=1'))).toBe(true);
    expect(q.push(item('/a?x=1&y=2'))).toBe(false);
    expect(q.size).toBe(2);
  });

  it('keeps items with different state keys apart', () => {
    const q = new CrawlQueue(LIMITS);
    expect(q.push(item('/#/a', 1, { stateKey: 'k1' }))).toBe(true);
    expect(q.push(item('/#/b', 1, { stateKey: 'k2' }))).toBe(true);
    expect(q.push(item('/#/a', 2, { stateKey: 'k1' }))).toBe(false);
    expect(q.push(item('/'))).toBe(true); // no state key: a different key
  });

  it('remembers keys after the item is dequeued', () => {
    const q = new CrawlQueue(LIMITS);
    q.push(item('/a'));
    q.next();
    expect(q.push(item('/a'))).toBe(false);
    expect(q.seen(`${O}/a`)).toBe(true);
  });

  it('markSeen blocks later pushes without enqueueing', () => {
    const q = new CrawlQueue(LIMITS);
    q.markSeen(`${O}/#/x|abc`);
    expect(q.size).toBe(0);
    expect(q.push(item('/#/x', 1, { stateKey: 'abc' }))).toBe(false);
  });

  it('rejects items deeper than maxDepth', () => {
    const q = new CrawlQueue({ ...LIMITS, maxDepth: 2 });
    expect(q.push(item('/a', 2))).toBe(true);
    expect(q.push(item('/b', 3))).toBe(false);
    expect(q.skipped()).toEqual([{ url: `${O}/b`, reason: 'max-depth' }]);
  });

  it('accepts at most maxPages items', () => {
    const q = new CrawlQueue({ ...LIMITS, maxPages: 3 });
    for (const p of ['/a', '/b', '/c', '/d', '/e']) q.push(item(p));
    expect(q.size).toBe(3);
    expect(q.skipped().map((s) => s.reason)).toEqual(['max-pages', 'max-pages']);
  });

  it('counts dequeued items towards maxPages', () => {
    const q = new CrawlQueue({ ...LIMITS, maxPages: 2 });
    q.push(item('/a'));
    q.next();
    q.push(item('/b'));
    q.next();
    expect(q.push(item('/c'))).toBe(false);
  });

  it('caps visits per pattern', () => {
    const q = new CrawlQueue({ ...LIMITS, maxPerPattern: 2 });
    expect(q.push(item('/products/1'))).toBe(true);
    expect(q.push(item('/products/2'))).toBe(true);
    expect(q.push(item('/products/3'))).toBe(false);
    expect(q.push(item('/products'))).toBe(true);
    expect(q.push(item('/products?page=2'))).toBe(true);
    expect(q.push(item('/products?page=3'))).toBe(false);
    expect(q.skipped()).toEqual([
      { url: `${O}/products/3`, reason: 'pattern-cap' },
      { url: `${O}/products?page=3`, reason: 'pattern-cap' },
    ]);
  });

  it('checks limits in a fixed order: duplicate, depth, pages, pattern', () => {
    const q = new CrawlQueue({ maxDepth: 1, maxPages: 1, maxPerPattern: 1 });
    q.push(item('/products/1'));
    // Fails depth, pages and pattern at once: depth wins.
    q.push(item('/products/2', 5));
    // Fails pages and pattern: pages wins.
    q.push(item('/products/3', 1));
    expect(q.skipped().map((s) => s.reason)).toEqual(['max-depth', 'max-pages']);
    // A duplicate is not recorded as a skip.
    q.push(item('/products/1', 5));
    expect(q.skipped()).toHaveLength(2);
  });

  it('records the parent of a skipped URL (the broken-link check needs the referrer)', () => {
    const q = new CrawlQueue({ ...LIMITS, maxPerPattern: 1 });
    q.push(item('/products/1'));
    q.push({ ...item('/products/2'), parentId: 'abc123' });
    expect(q.skipped()).toEqual([
      { url: `${O}/products/2`, reason: 'pattern-cap', parentId: 'abc123' },
    ]);
  });

  it('ignores unparseable URLs', () => {
    const q = new CrawlQueue(LIMITS);
    expect(q.push({ ...item('/a'), url: 'http://[bad' })).toBe(false);
    expect(q.pushBatch([{ ...item('/a'), url: 'http://[bad' }, item('/b')])).toBe(1);
  });

  describe('pushBatch', () => {
    const batch = [item('/products/2'), item('/about'), item('/products?page=2'), item('/cart')];

    it('sorts a batch by normalised URL before pushing', () => {
      const q = new CrawlQueue(LIMITS);
      expect(q.pushBatch(batch)).toBe(4);
      expect(drain(q)).toEqual(['/about', '/cart', '/products/2', '/products?page=2']);
    });

    it('gives the same order for any input order', () => {
      const orders = [batch, [...batch].reverse(), [batch[2]!, batch[0]!, batch[3]!, batch[1]!]];
      const results = orders.map((b) => {
        const q = new CrawlQueue(LIMITS);
        q.pushBatch(b);
        return drain(q);
      });
      expect(results[1]).toEqual(results[0]);
      expect(results[2]).toEqual(results[0]);
    });

    it('applies the pattern cap to the sorted order, so the same items win', () => {
      const ids = [5, 3, 1, 4, 2];
      const run = (order: number[]) => {
        const q = new CrawlQueue({ ...LIMITS, maxPerPattern: 3 });
        q.pushBatch(order.map((i) => item(`/products/${i}`)));
        return drain(q);
      };
      expect(run(ids)).toEqual(['/products/1', '/products/2', '/products/3']);
      expect(run([...ids].reverse())).toEqual(run(ids));
    });

    it('keeps batches FIFO relative to each other', () => {
      const q = new CrawlQueue(LIMITS);
      q.pushBatch([item('/z')]);
      q.pushBatch([item('/b'), item('/a')]);
      expect(drain(q)).toEqual(['/z', '/a', '/b']);
    });
  });
});
