import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formId } from '../../../src/agent/forms.js';
import type { FormRecord } from '../../../src/core/types.js';
import { normalise } from '../../../src/core/url.js';
import { pageId } from '../../../src/crawler/crawler.js';

// Task 3.14 keeps `#/` hash routes in normalise(). bug-zoo has none, so its normalised URLs, page
// ids and form ids must be exactly what they were before the change: these values were computed
// with the old normalise() (which dropped every fragment) and are hard-coded on purpose. The
// form ids feed the plan/act/judge requests, so equal values mean the M4/M5 cache still hits.
const B = 'http://localhost:3000';
const BEFORE: Record<string, [string, string]> = {
  '/': [`${B}/`, '056faa8fb0f1'],
  '/products': [`${B}/products`, '4c4182395ed3'],
  '/products?page=1': [`${B}/products?page=1`, '23e93f22146c'],
  '/products?page=2': [`${B}/products?page=2`, '8cfc85f01a1b'],
  '/products?page=3': [`${B}/products?page=3`, '46597892e32e'],
  '/products/1': [`${B}/products/1`, '8b832b2e2653'],
  '/search': [`${B}/search`, '94b62b1a4e2c'],
  '/cart': [`${B}/cart`, '6b9ad76dd9ee'],
  '/checkout': [`${B}/checkout`, 'a8ee3d1c1e26'],
  '/login': [`${B}/login`, 'a857d332447b'],
  '/signup': [`${B}/signup`, '7f73d5647b7d'],
  '/account': [`${B}/account`, '6d984151e5cb'],
  '/about-us': [`${B}/about-us`, '59225c0c3b54'],
  '/contact': [`${B}/contact`, 'd64fb5045da9'],
  '/about': [`${B}/about`, '6867f2ce191d'],
  '/press': [`${B}/press`, 'd738efdae3c0'],
  '/account/profile': [`${B}/account/profile`, 'a725d4ad2413'],
  '/account/orders': [`${B}/account/orders`, '4992a1f033ff'],
  '/account/settings': [`${B}/account/settings`, 'a3d70c1b9764'],
  // In-page fragments still collapse onto their page.
  '/#main': [`${B}/`, '056faa8fb0f1'],
  '/products/1#reviews': [`${B}/products/1`, '8b832b2e2653'],
  '/about-us#': [`${B}/about-us`, '59225c0c3b54'],
  '/signup?utm_source=x#top': [`${B}/signup`, '7f73d5647b7d'],
};
const FORM_IDS: Record<string, string> = {
  '/signup': '78e7a2f1d378',
  '/checkout': '9d0db42fb04b',
  '/login': '13d4bc7346ed',
  '/products/1': '51030eb19c1b',
  '/contact': '24854531a3b6',
  '/search': '61ad9c77679b',
};

describe('bug-zoo URLs and ids are unchanged by the hash-route rule', () => {
  it('covers every route in bug-zoo/routes.json', () => {
    const routes = (
      JSON.parse(readFileSync('bug-zoo/routes.json', 'utf8')) as { routes: { path: string }[] }
    ).routes.map((r) => r.path.replace(':id', '1'));
    expect(routes.every((p) => p in BEFORE)).toBe(true);
  });

  it.each(Object.entries(BEFORE))('%s', (p, [url, id]) => {
    const n = normalise(`${B}${p}`);
    expect(n).toBe(url);
    expect(pageId(n)).toBe(id);
  });

  it('form ids of the recorded M4 forms are unchanged', () => {
    const { forms } = JSON.parse(readFileSync('test/fixtures/flows/m4-run.json', 'utf8')) as {
      forms: FormRecord[];
    };
    for (const f of forms) {
      const p = new URL(f.url).pathname;
      expect(formId(normalise(f.url), f.fields), p).toBe(FORM_IDS[p]);
      expect(f.id).toBe(FORM_IDS[p]);
    }
  });
});
