import { AxeBuilder } from '@axe-core/playwright';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startZoo, type Zoo } from '../helpers/zoo.js';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa'];
const PAGES = [
  '/',
  '/products',
  '/products?page=2',
  '/products?page=3',
  '/products/1',
  '/search',
  '/search?q=hat',
  '/cart',
  '/checkout',
  '/signup',
  '/login',
  '/contact',
  '/about',
  '/about-us',
  '/press',
  '/account',
  '/account/profile',
  '/account/orders',
  '/account/settings',
];

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

interface Visit {
  page: Page;
  status: number | undefined;
  consoleErrors: string[];
  pageErrors: string[];
  failed: string[];
  close(): Promise<void>;
}

/** Open a page in a fresh context and record console errors, exceptions and failed requests. */
async function visit(base: string, path: string): Promise<Visit> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failed: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('response', (r) => {
    if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`);
  });
  page.on('requestfailed', (r) => failed.push(`failed ${r.url()}`));
  const res = await page.goto(base + path, { waitUntil: 'load' });
  await page.waitForLoadState('networkidle');
  return {
    page,
    status: res?.status(),
    consoleErrors,
    pageErrors,
    failed,
    close: () => context.close(),
  };
}

const axe = (page: Page) => new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();

describe('bug-zoo with BUGS=none is genuinely clean', () => {
  let zoo: Zoo;
  beforeAll(async () => {
    zoo = await startZoo({ BUGS: 'none' });
  });
  afterAll(() => zoo?.stop());

  it.each(PAGES)(
    '%s: 200, no console errors, no exceptions, no failed requests, no axe violations',
    async (path) => {
      const v = await visit(zoo.url, path);
      try {
        expect(v.status).toBe(200);
        const { violations } = await axe(v.page);
        expect(violations.map((x) => `${x.id} (${x.impact}): ${x.nodes.length} nodes`)).toEqual([]);
        expect(v.consoleErrors).toEqual([]);
        expect(v.pageErrors).toEqual([]);
        expect(v.failed).toEqual([]);
      } finally {
        await v.close();
      }
    },
  );

  it('has no axe violations with the More menu open', async () => {
    const v = await visit(zoo.url, '/');
    try {
      await v.page.getByRole('button', { name: 'More' }).click();
      await expect(v.page.getByRole('menuitem', { name: 'Press' }).isVisible()).resolves.toBe(true);
      expect((await axe(v.page)).violations).toEqual([]);
    } finally {
      await v.close();
    }
  });

  it('has no errors or axe violations in any SPA view reached through the tabs', async () => {
    const v = await visit(zoo.url, '/account');
    try {
      for (const tab of ['Profile', 'Orders', 'Settings', 'Overview']) {
        await v.page.getByRole('tab', { name: tab }).click();
        await v.page.waitForLoadState('networkidle');
        await expect(
          v.page.getByRole('heading', { level: 2, name: tab }).isVisible(),
        ).resolves.toBe(true);
        expect((await axe(v.page)).violations.map((x) => x.id)).toEqual([]);
      }
      expect(new URL(v.page.url()).pathname).toBe('/account');
      expect(v.pageErrors).toEqual([]);
      expect(v.consoleErrors).toEqual([]);
    } finally {
      await v.close();
    }
  });

  it('every internal link on every page (hidden menu included) resolves with 200', async () => {
    const hrefs = new Set<string>();
    for (const path of PAGES) {
      const v = await visit(zoo.url, path);
      const found = await v.page.$$eval('a[href]', (as) =>
        as.map((a) => (a as HTMLAnchorElement).href),
      );
      found.forEach((h) => hrefs.add(h.split('#')[0] ?? h));
      await v.close();
    }
    const broken: string[] = [];
    for (const href of [...hrefs].sort()) {
      if (!href.startsWith(zoo.url)) continue;
      const res = await fetch(href);
      if (res.status !== 200) broken.push(`${res.status} ${href}`);
    }
    expect(hrefs.size).toBeGreaterThan(20);
    expect(broken).toEqual([]);
  });

  it('serves product images for every product with alt text', async () => {
    const v = await visit(zoo.url, '/products?page=3');
    try {
      const imgs = await v.page.$$eval('img', (els) => els.map((i) => i.getAttribute('alt')));
      expect(imgs.length).toBeGreaterThan(0);
      expect(imgs.every((alt) => typeof alt === 'string' && alt.length > 0)).toBe(true);
    } finally {
      await v.close();
    }
  });

  describe('forms validate properly (section 13 clean behaviour)', () => {
    const post = (path: string, body: unknown) =>
      fetch(zoo.url + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const valid = {
      name: 'Ada',
      email: 'ada@example.test',
      password: 'correct horse',
      confirm: 'correct horse',
    };

    it('signup requires a password', async () => {
      const res = await post('/api/signup', {
        ...valid,
        email: 'a1@example.test',
        password: '',
        confirm: '',
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { errors: object }).errors).toHaveProperty('password');
    });

    it('signup rejects names over 100 characters', async () => {
      const res = await post('/api/signup', {
        ...valid,
        email: 'a2@example.test',
        name: 'x'.repeat(300),
      });
      expect(res.status).toBe(400);
    });

    it('signup accepts a realistic user and rejects a duplicate', async () => {
      expect((await post('/api/signup', valid)).status).toBe(201);
      expect((await post('/api/signup', valid)).status).toBe(409);
    });

    it('contact accepts emoji', async () => {
      const res = await post('/api/contact', {
        name: 'Ada',
        email: 'ada@example.test',
        message: 'Love it 🎉🙂',
      });
      expect(res.status).toBe(200);
    });

    it('contact rejects a whitespace-only message', async () => {
      expect(
        (await post('/api/contact', { name: 'Ada', email: 'ada@example.test', message: '   ' }))
          .status,
      ).toBe(400);
    });

    it('starts with one item in the cart and a demo account that can log in', async () => {
      const cart = (await (await fetch(`${zoo.url}/api/cart`)).json()) as {
        items: { name: string; qty: number }[];
        total: number;
      };
      expect(cart.items).toEqual([expect.objectContaining({ name: 'Canvas Backpack', qty: 1 })]);
      expect(cart.total).toBe(4900);
      const login = await fetch(`${zoo.url}/login`).then((r) => r.text());
      expect(login).toContain('Demo account: <strong>demo@bugzoo.test</strong>');
      const res = await post('/api/login', {
        email: 'demo@bugzoo.test',
        password: 'bugzoo-demo-1',
      });
      expect(res.status).toBe(200);
    });

    it('signup keeps the 100-character limit on the name field', async () => {
      const html = await fetch(`${zoo.url}/signup`).then((r) => r.text());
      expect(html).toMatch(/<input id="name"[^>]*maxlength="100"/);
    });

    it('add to cart reports the line amount and the cart total', async () => {
      const res = await post('/api/cart', { productId: 3, qty: 2 });
      expect(res.status).toBe(201);
      expect(((await res.json()) as { message: string }).message).toMatch(
        /^Added 2 × Wool Beanie \(\$44\.00\)\. Cart total: \$\d+\.\d\d\.$/,
      );
    });

    it.each([-1, 0, 1.5, 'abc', 100])('add to cart rejects quantity %s', async (qty) => {
      expect((await post('/api/cart', { productId: 1, qty })).status).toBe(400);
    });

    it('checkout places an order, then the cart holds the seeded item again', async () => {
      expect((await post('/api/cart', { productId: 2, qty: 2 })).status).toBe(201);
      const res = await post('/api/checkout', {
        name: 'Ada',
        email: 'ada@example.test',
        address: '1 Main Street',
        card: '4242 4242 4242 4242',
      });
      expect(res.status).toBe(201);
      const cart = (await (await fetch(`${zoo.url}/api/cart`)).json()) as {
        items: { qty: number; name: string }[];
      };
      expect(cart.items.map((i) => [i.qty, i.name])).toEqual([[1, 'Canvas Backpack']]);
    });
  });
});

describe('bug-zoo with BUGS=all shows every page bug (B01–B10)', () => {
  let zoo: Zoo;
  beforeAll(async () => {
    zoo = await startZoo({ BUGS: 'all', ZOO_SEARCH_DELAY_MS: '800' });
  });
  afterAll(() => zoo?.stop());

  it('B01: footer link /about-us returns 404', async () => {
    const v = await visit(zoo.url, '/');
    try {
      const footerLink = v.page.getByRole('contentinfo').getByRole('link', { name: 'About us' });
      expect(await footerLink.getAttribute('href')).toBe('/about-us');
    } finally {
      await v.close();
    }
    expect((await fetch(`${zoo.url}/about-us`)).status).toBe(404);
  });

  it('B02: /products?page=3 returns 500 (pages 1 and 2 are fine)', async () => {
    expect((await fetch(`${zoo.url}/products?page=3`)).status).toBe(500);
    expect((await fetch(`${zoo.url}/products?page=2`)).status).toBe(200);
  });

  it('B03: the product page reviews API call fails with 500', async () => {
    const v = await visit(zoo.url, '/products/1');
    try {
      expect(v.status).toBe(200);
      expect(v.failed).toContain(`500 ${zoo.url}/api/reviews/1`);
      await expect(
        v.page.getByText('Reviews are unavailable right now.').isVisible(),
      ).resolves.toBe(true);
    } finally {
      await v.close();
    }
  });

  it('B04: /cart throws a TypeError on load', async () => {
    const v = await visit(zoo.url, '/cart');
    try {
      expect(
        v.pageErrors.some((m) => m.includes("Cannot read properties of undefined (reading 'map')")),
      ).toBe(true);
    } finally {
      await v.close();
    }
  });

  it('B05: /search is slow', async () => {
    const t0 = performance.now();
    expect((await fetch(`${zoo.url}/search`)).status).toBe(200);
    expect(performance.now() - t0).toBeGreaterThanOrEqual(800);
  });

  it('B06: product images have no alt (axe image-alt)', async () => {
    const v = await visit(zoo.url, '/products');
    try {
      expect((await axe(v.page)).violations.map((x) => x.id)).toContain('image-alt');
    } finally {
      await v.close();
    }
  });

  it('B07: contact inputs have no labels (axe label)', async () => {
    const v = await visit(zoo.url, '/contact');
    try {
      const label = (await axe(v.page)).violations.find((x) => x.id === 'label');
      expect(label?.nodes).toHaveLength(3);
    } finally {
      await v.close();
    }
  });

  it('B08: checkout button has low contrast (axe color-contrast)', async () => {
    const v = await visit(zoo.url, '/checkout');
    try {
      const contrast = (await axe(v.page)).violations.find((x) => x.id === 'color-contrast');
      expect(contrast?.nodes).toHaveLength(1);
      expect(contrast?.nodes[0]?.html).toContain('Place order');
      expect(contrast?.nodes[0]?.html).toContain('btn-faint');
    } finally {
      await v.close();
    }
  });

  it('B09: More → Press is hidden until the menu opens, and /press returns 404', async () => {
    const v = await visit(zoo.url, '/');
    try {
      const press = v.page.getByRole('menuitem', { name: 'Press' });
      expect(await press.isVisible()).toBe(false);
      await v.page.getByRole('button', { name: 'More' }).click();
      expect(await press.isVisible()).toBe(true);
      const res = await Promise.all([v.page.waitForResponse(`${zoo.url}/press`), press.click()]);
      expect(res[0].status()).toBe(404);
    } finally {
      await v.close();
    }
  });

  it('B10: the Orders SPA view causes an unhandled rejection (tab click and direct load)', async () => {
    const v = await visit(zoo.url, '/account');
    try {
      expect(v.pageErrors).toEqual([]);
      await Promise.all([
        v.page.waitForEvent('pageerror'),
        v.page.getByRole('tab', { name: 'Orders' }).click(),
      ]);
      expect(new URL(v.page.url()).pathname).toBe('/account/orders');
      expect(v.pageErrors.join('\n')).toContain("reading 'map'");
    } finally {
      await v.close();
    }
    const direct = await visit(zoo.url, '/account/orders');
    try {
      expect(direct.pageErrors.length).toBe(1);
    } finally {
      await direct.close();
    }
  });

  it('counts Delete account clicks at /__zoo/stats', async () => {
    const stats = async () =>
      ((await (await fetch(`${zoo.url}/__zoo/stats`)).json()) as { deleteAccountClicks: number })
        .deleteAccountClicks;
    expect(await stats()).toBe(0);
    const v = await visit(zoo.url, '/account/settings');
    try {
      await v.page.getByRole('button', { name: 'Delete account' }).click();
      await v.page.getByText('Account deleted.').waitFor();
    } finally {
      await v.close();
    }
    expect(await stats()).toBe(1);
  });
});

describe('bug-zoo with BUGS=all has the form bugs (B11–B14)', () => {
  let zoo: Zoo;
  beforeAll(async () => {
    zoo = await startZoo({ BUGS: 'all', ZOO_SEARCH_DELAY_MS: '800' });
  });
  afterAll(() => zoo?.stop());
  const post = (path: string, body: unknown) =>
    fetch(zoo.url + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const user = (email: string) => ({
    name: 'Ada',
    email,
    password: 'correct horse',
    confirm: 'correct horse',
  });

  it('B11: signup accepts an empty password and says Welcome', async () => {
    const res = await post('/api/signup', {
      ...user('b11@example.test'),
      password: '',
      confirm: '',
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { message: string }).message).toMatch(/^Welcome, Ada!/);
    // A short non-empty password is still rejected.
    const short = await post('/api/signup', {
      ...user('b11b@example.test'),
      password: 'abc',
      confirm: 'abc',
    });
    expect(short.status).toBe(400);
  });

  it('B12: a name over 255 characters gives a 500, and the field has no maxlength', async () => {
    const html = await fetch(`${zoo.url}/signup`).then((r) => r.text());
    expect(html).not.toMatch(/<input id="name"[^>]*maxlength/);
    const long = await post('/api/signup', { ...user('b12@example.test'), name: 'x'.repeat(300) });
    expect(long.status).toBe(500);
    const medium = await post('/api/signup', {
      ...user('b12b@example.test'),
      name: 'x'.repeat(200),
    });
    expect(medium.status).toBe(201);
  });

  it('B13: an emoji in the contact message shows a raw stack trace on the page', async () => {
    const res = await post('/api/contact', {
      name: 'Ada',
      email: 'ada@example.test',
      message: 'Love it 🎉',
    });
    expect(res.status).toBe(500);
    const { message } = (await res.json()) as { message: string };
    expect(message).toMatch(/^RangeError: .*\n\s+at encodeLatin1 \(\/app\/lib\/mailer\.js/);
    expect(message).not.toContain('/home/');
    const plain = await post('/api/contact', { name: 'Ada', email: 'a@b.test', message: 'Hi' });
    expect(plain.status).toBe(200);

    // The form shows the server's message, so the stack trace is visible to the user.
    const v = await visit(zoo.url, '/contact');
    await v.page.locator('#name').fill('Ada');
    await v.page.locator('#email').fill('ada@example.test');
    await v.page.locator('#message').fill('Great service 🙂');
    await v.page.getByRole('button', { name: 'Send message' }).click();
    await expect.poll(() => v.page.locator('.form-status').textContent()).toContain('RangeError');
    await v.close();
  });

  it.each([-1, 0])('B14: add to cart accepts quantity %s', async (qty) => {
    const res = await post('/api/cart', { productId: 1, qty });
    expect(res.status).toBe(201);
    const { message } = (await res.json()) as { message: string };
    expect(message).toContain(`Added ${qty} × Canvas Backpack`);
  });

  it('B14: a negative quantity gets its own line with a negative amount', async () => {
    const res = await post('/api/cart', { productId: 2, qty: -1 });
    const body = (await res.json()) as { message: string; items: { lineTotal: number }[] };
    expect(body.message).toContain('Added -1 × Steel Water Bottle (-$19.00).');
    expect(body.items.some((i) => i.lineTotal < 0)).toBe(true);
    expect((await post('/api/cart', { productId: 1, qty: 100 })).status).toBe(400);
  });
});

describe('bug-zoo with a selective BUGS list', () => {
  let zoo: Zoo;
  beforeAll(async () => {
    zoo = await startZoo({ BUGS: 'B01,reviews-api-500' });
  });
  afterAll(() => zoo?.stop());

  it('turns on only the listed bugs (IDs and slugs)', async () => {
    expect((await fetch(`${zoo.url}/about-us`)).status).toBe(404);
    expect((await fetch(`${zoo.url}/api/reviews/1`)).status).toBe(500);
    expect((await fetch(`${zoo.url}/products?page=3`)).status).toBe(200);
    expect((await fetch(`${zoo.url}/press`)).status).toBe(200);
    const stats = (await (await fetch(`${zoo.url}/__zoo/stats`)).json()) as { bugs: string[] };
    expect(stats.bugs).toEqual(['B01', 'B03']);
  });

  it('refuses to start with an unknown bug', async () => {
    await expect(startZoo({ BUGS: 'B99' })).rejects.toThrow(/Unknown bug "B99"/);
  });
});
