import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import type { Flow, FormRecord, PageRecord } from '../../../src/core/types.js';
import {
  assertion,
  buildCases,
  lit,
  mirrorsOf,
  outcomeOf,
  rx,
  safeLocator,
  toSpec,
  unquote,
} from '../../../src/flows/codegen.js';
import { labelFlows } from '../../../src/flows/label.js';

const fixture = JSON.parse(
  readFileSync(new URL('../../fixtures/flows/m4-run.json', import.meta.url), 'utf8'),
) as { forms: FormRecord[]; pages: PageRecord[] };
const forms = () => structuredClone(fixture.forms);
const flowOf = (kind: Flow['kind'], fs = forms()) => {
  const flow = labelFlows(fs, fixture.pages).find((f) => f.kind === kind);
  if (!flow) throw new Error(`no ${kind} flow`);
  return flow;
};
const DATE = { date: '2026-12-09' };
const codeOf = (r: ReturnType<typeof toSpec>) => {
  if ('skip' in r) throw new Error(r.skip);
  return r;
};

describe('literals', () => {
  it('lit escapes quotes, backslashes and control characters, keeps emoji', () => {
    expect(lit(`it's a \\ "x"`)).toBe(`'it\\'s a \\\\ "x"'`);
    expect(lit('a\nb c')).toBe("'a\\u000ab\\u2028c'");
    expect(lit('Jänë 🚀')).toBe("'Jänë 🚀'");
    // Round trip through the JS parser.
    for (const s of [`'"\\\n\t\u0000x`, '🚀 ok', 'a'.repeat(300)]) {
      expect(runInNewContext(lit(s))).toBe(s);
    }
  });

  it('rx escapes regex syntax and slashes, and generalises digit runs', () => {
    expect(rx('Order #1001 confirmed. Total $49.00.')).toBe(
      String.raw`/Order #\d+ confirmed\. Total \$\d+\.\d+\./`,
    );
    expect(rx('/search?q=a+b', true)).toBe(String.raw`/\/search\?q=a\+b$/`);
    const re = runInNewContext(rx('Added 2 × Bag ($98.00). (x/y)')) as RegExp;
    expect(re.test('Added 17 × Bag ($1.50). (x/y)')).toBe(true);
    expect(re.test('Added -5 × Bag (-$245.00). (x/y)')).toBe(false);
  });

  it('unquote reads Playwright single-quoted literals', () => {
    expect(unquote(String.raw`'it\'s \\ \n é \u{1F680}'`)).toBe("it's \\ \n é 🚀");
  });
});

describe('safeLocator', () => {
  it('re-emits getBy* locators with our own literals', () => {
    expect(safeLocator("getByRole('textbox', { name: 'Password', exact: true })")).toBe(
      "page.getByRole('textbox', { name: 'Password', exact: true })",
    );
    expect(safeLocator("getByLabel('E-mail')")).toBe("page.getByLabel('E-mail')");
    expect(
      safeLocator("getByRole('dialog', { name: 'Sign in' }).getByRole('button', { name: 'Go' })"),
    ).toBe("page.getByRole('dialog', { name: 'Sign in' }).getByRole('button', { name: 'Go' })");
    expect(safeLocator(String.raw`getByText('It\'s done')`)).toBe(
      String.raw`page.getByText('It\'s done')`,
    );
  });

  it('refuses CSS, nth/first/last, regex names, unknown options and trailing code', () => {
    for (const src of [
      "locator('#name')",
      "getByRole('button').nth(1)",
      "getByRole('button').first()",
      "getByRole('button', { name: /Go/i })",
      "getByRole('button', { name: 'Go', foo: 'x' })",
      "getByRole('button'); process.exit(1)",
      "getByRole('button', { name: 'a' + require('fs') })",
      '',
    ]) {
      expect(safeLocator(src), src).toBeUndefined();
    }
  });
});

describe('outcomeOf / assertion', () => {
  const form = { url: 'http://localhost:3000/signup' };
  const res = (url: string, excerpt: string) => ({
    set: 's',
    verdict: 'expected' as const,
    reason: '',
    evidence: { url, consoleErrors: [], failedRequests: [], snapshotExcerpt: excerpt },
  });

  it('a URL change wins and is asserted as an anchored regex', () => {
    const o = outcomeOf(
      { url: 'http://localhost:3000/search' },
      res('http://localhost:3000/search?q=boots+2', '- status: x'),
    );
    expect(o).toEqual({ kind: 'url', route: '/search?q=boots+2' });
    expect(assertion(o!)).toBe(
      String.raw`await expect(page).toHaveURL(/\/search\?q=boots\+\d+$/);`,
    );
  });

  it('else the first status/alert text before the --- separator, scoped to its role', () => {
    const o = outcomeOf(
      form,
      res(
        'http://localhost:3000/signup',
        '- status: "Order #7 ok."\n- alert: no\n---\n- status: later',
      ),
    );
    expect(o).toEqual({ kind: 'text', role: 'status', text: 'Order #7 ok.' });
    expect(assertion(o!)).toBe(
      String.raw`await expect(page.getByRole('status')).toContainText(/Order #\d+ ok\./);`,
    );
    expect(assertion(outcomeOf(form, res('/signup', "- alert: 'It''s wrong'\n---\n- form"))!)).toBe(
      `await expect(page.getByRole('alert')).toContainText('It\\'s wrong');`,
    );
  });

  it('nothing to assert: same URL and no status/alert text before ---', () => {
    // No separator: the excerpt is the form region only, so a status line there is not used.
    expect(outcomeOf(form, res('/signup', '- status: Welcome\n- textbox "Name"'))).toBeUndefined();
    expect(outcomeOf(form, res('/signup', '---\n- status: Welcome'))).toBeUndefined();
    expect(outcomeOf(form, res('/signup', '- heading "Sign up"'))).toBeUndefined();
  });
});

describe('mirrorsOf', () => {
  it('a confirmation field with the same realistic value mirrors its source, not the reverse', () => {
    const set = {
      name: 'r',
      kind: 'realistic' as const,
      values: { Password: 'pw', 'Confirm password': 'pw', 'Repeat Email': 'x', Name: 'pw' },
    };
    expect(mirrorsOf('Password', set)).toEqual(['Confirm password']);
    expect(mirrorsOf('Confirm password', set)).toEqual([]);
    expect(mirrorsOf('Email', set)).toEqual([]);
  });
});

describe('buildCases on the M4 run', () => {
  it('signup: happy path, expected edges, derived "only <field> empty"; the crash is a note', () => {
    const r = buildCases(flowOf('signup'), forms());
    if ('skip' in r) throw new Error(r.skip);
    expect(r.cases.map((c) => [c.name.split(' → ')[0], c.derived])).toEqual([
      ['signup: realistic', false],
      ['signup: empty fields', false],
      ['signup: unicode and emoji', false],
      ['signup: invalid email', false],
      ['signup: password mismatch', false],
      ['signup: whitespace only', false],
      ['signup: only Name empty (derived)', true],
      ['signup: only Email empty (derived)', true],
      ['signup: only Password + Confirm password empty (derived)', true],
      ['signup: only Confirm password empty (derived)', true],
    ]);
    expect(r.notes).toEqual(['"very long name" on /signup: judged unexpected (crash)']);
    const pw = r.cases.find((c) => c.set === 'only Password + Confirm password empty (derived)');
    expect(pw?.values).toEqual({
      Name: 'Jane Doe',
      Email: 'jane.doe@example.com',
      Password: '',
      'Confirm password': '',
    });
    expect(pw?.form).toBe('/signup');
  });

  it('a derived set equal to an existing set is not duplicated', () => {
    const fs = forms();
    const signup = fs.find((f) => f.url.endsWith('/signup'))!;
    signup.plan!.sets.push({
      name: 'no password',
      kind: 'edge',
      values: { Password: '', 'Confirm password': '' },
    });
    signup.results.push({
      ...signup.results.find((x) => x.set === 'empty fields')!,
      set: 'no password',
    });
    const r = buildCases(flowOf('signup', fs), fs);
    if ('skip' in r) throw new Error(r.skip);
    expect(r.cases.some((c) => c.set === 'only Password + Confirm password empty (derived)')).toBe(
      false,
    );
    expect(r.notes).toContain(
      'only Password + Confirm password empty: already covered by "no password"',
    );
  });

  it('a realistic set not judged expected drops only the happy path; edges stay', () => {
    const fs = forms();
    const login = fs.find((f) => f.url.endsWith('/login'))!;
    login.results[0]!.verdict = 'unexpected';
    const r = buildCases(flowOf('login', fs), fs);
    if ('skip' in r) throw new Error(r.skip);
    expect(r.notes[0]).toBe('happy path skipped: /login: the realistic set was judged unexpected');
    expect(r.cases.some((c) => c.happy)).toBe(false);
    expect(r.cases.map((c) => c.set)).toEqual([
      'empty fields',
      'invalid email format',
      'very long password',
      'unicode and emoji',
      'whitespace only',
      'only Email empty (derived)',
      'only Password empty (derived)',
    ]);
  });

  it('only the happy path is flagged happy', () => {
    const r = buildCases(flowOf('login'), forms());
    if ('skip' in r) throw new Error(r.skip);
    expect(r.cases.filter((c) => c.happy).map((c) => c.set)).toEqual(['realistic']);
  });

  it('a chain step whose realistic set was misjudged keeps its expected edge tests, standalone', () => {
    const fs = forms();
    const cart = fs.find((f) => f.url.endsWith('/products/1'))!;
    // As on the clean app: the edge quantities are rejected and judged expected.
    for (const res of cart.results.filter((x) => x.set !== 'realistic' && x.verdict !== 'error')) {
      res.verdict = 'expected';
      res.evidence.status = 400;
      res.evidence.snapshotExcerpt = '- status: Please fix the highlighted fields.\n---\n- form';
    }
    const r = buildCases(flowOf('checkout', fs), fs);
    if ('skip' in r) throw new Error(r.skip);
    expect(r.notes[0]).toBe(
      'chain step skipped: /products/1: the realistic set was judged unexpected',
    );
    const cartTests = r.cases.filter((c) => c.form === '/products/1');
    expect(cartTests.map((c) => c.name.split(' → ')[0])).toEqual([
      'checkout: add to cart: empty quantity',
      'checkout: add to cart: zero quantity',
      'checkout: add to cart: negative quantity',
      'checkout: add to cart: very large quantity',
    ]);
    expect(cartTests[2]?.body).toEqual([
      "await page.goto('/products/1');",
      "await page.getByRole('spinbutton', { name: 'Quantity' }).fill('-5');",
      "await page.getByRole('button', { name: 'Add to cart' }).click();",
      "await expect(page.getByRole('status')).toContainText('Please fix the highlighted fields.');",
    ]);
    // The checkout happy path runs without the cart step.
    expect(r.cases.find((c) => c.happy)?.body[0]).toBe("await page.goto('/checkout');");
  });

  it('skips the flow when a step has no role or label', () => {
    const fs = forms();
    const login = fs.find((f) => f.url.endsWith('/login'))!;
    const fill = login.actionLog.find((c) => c.tool === 'browser_fill_form')!;
    fill.code = ["await page.locator('#email').fill('x');", "await page.locator('#pw').fill('y');"];
    for (const f of fill.args.fields as Record<string, unknown>[]) {
      delete f.name;
      delete f.element;
    }
    const r = buildCases(flowOf('login', fs), fs);
    expect(r).toEqual({
      skip: expect.stringMatching(/: field 1 of \/login has no role or label$/) as unknown,
    });
  });

  it('falls back to getByLabel when the recorded locator is CSS', () => {
    const fs = forms();
    const login = fs.find((f) => f.url.endsWith('/login'))!;
    const fill = login.actionLog.find((c) => c.tool === 'browser_fill_form')!;
    fill.code = ["await page.locator('#email').fill('x');", "await page.locator('#pw').fill('y');"];
    const r = codeOf(toSpec(flowOf('login', fs), fs, DATE));
    expect(r.code).toContain("await page.getByLabel('Email').fill('demo@bugzoo.test');");
    expect(r.code).not.toContain('locator(');
  });

  it('skips the flow when the agent never submitted', () => {
    const fs = forms();
    const login = fs.find((f) => f.url.endsWith('/login'))!;
    login.actionLog = login.actionLog.filter((c) => c.tool !== 'browser_click');
    expect(buildCases(flowOf('login', fs), fs)).toEqual({
      skip: '/login: the agent never submitted the form',
    });
  });

  it('a happy path with nothing to assert is a note; the edge tests stay', () => {
    const fs = forms();
    const login = fs.find((f) => f.url.endsWith('/login'))!;
    login.results[0]!.evidence.snapshotExcerpt = '- heading "Log in"';
    const r = buildCases(flowOf('login', fs), fs);
    if ('skip' in r) throw new Error(r.skip);
    expect(r.notes[0]).toBe('happy path skipped: /login: no URL change and no status/alert text');
    expect(r.cases).toHaveLength(7);
  });

  it('a flow where no set can become a test is skipped with every reason', () => {
    const fs = forms();
    const login = fs.find((f) => f.url.endsWith('/login'))!;
    for (const res of login.results) {
      res.verdict = 'unexpected';
      res.category = 'wrong-result';
    }
    const r = buildCases(flowOf('login', fs), fs);
    expect('skip' in r && r.skip).toBe(
      'no input set could become a test: happy path skipped: /login: the realistic set was ' +
        'judged unexpected; "empty fields" on /login: judged unexpected (wrong-result); "invalid email format" ' +
        'on /login: judged unexpected (wrong-result); "very long password" on /login: judged unexpected (wrong-result); ' +
        '"unicode and emoji" on /login: judged unexpected (wrong-result); "whitespace only" on /login: judged ' +
        'unexpected (wrong-result); /login: no rejection message observed, so no derived tests',
    );
  });

  it('search asserts URLs; the add-to-cart realistic misjudgement drops the chain step', () => {
    const s = buildCases(flowOf('search'), forms());
    if ('skip' in s) throw new Error(s.skip);
    expect(s.cases[0]?.body.at(-1)).toBe(
      String.raw`await expect(page).toHaveURL(/\/search\?q=hiking\+boots$/);`,
    );
    const c = buildCases(flowOf('checkout'), forms());
    if ('skip' in c) throw new Error(c.skip);
    expect(c.notes[0]).toBe(
      'chain step skipped: /products/1: the realistic set was judged unexpected',
    );
    expect(c.cases[0]?.body[0]).toBe("await page.goto('/checkout');");
  });
});

describe('toSpec snapshots (3 recorded action logs)', () => {
  it('signup', () => {
    const r = codeOf(toSpec(flowOf('signup'), forms(), DATE));
    expect(r.code).toContain('const uniqueEmail = (n: number): string =>');
    expect(r.code).toContain("const PASSWORD = 'Explorer-Test-Pass-1!';");
    expect(r.code).not.toContain('SecurePassword123!');
    expect(r.code).not.toContain('jane.doe@example.com');
    expect(r.code).toMatchSnapshot();
  });

  it('login (demo credentials kept: unique emails and the test password are signup-only)', () => {
    const r = codeOf(toSpec(flowOf('login'), forms(), DATE));
    expect(r.code).toContain("fill('demo@bugzoo.test')");
    expect(r.code).not.toContain('uniqueEmail');
    expect(r.code).toMatchSnapshot();
  });

  it('checkout chained with add-to-cart (realistic add-to-cart treated as expected here)', () => {
    // In the M4 run the judge called the correct "$98.00" total wrong-result (a known false
    // positive); this snapshot shows the chain as it is generated when that set is expected.
    const fs = forms();
    const cart = fs.find((f) => f.url.endsWith('/products/1'))!;
    cart.results[0]!.verdict = 'expected';
    const r = codeOf(toSpec(flowOf('checkout', fs), fs, DATE));
    expect(r.code).toContain('// Source forms: /products/1 → /checkout');
    expect(r.cases[0]?.body.slice(0, 4)).toEqual([
      "await page.goto('/products/1');",
      "await page.getByRole('spinbutton', { name: 'Quantity' }).fill('1');",
      "await page.getByRole('button', { name: 'Add to cart' }).click();",
      String.raw`await expect(page.getByRole('status')).toContainText(/Added \d+ × Canvas Backpack \(\$\d+\.\d+\)\. Cart total: \$\d+\.\d+\./);`,
    ]);
    // The add-to-cart edge tests stand alone (no checkout); B14's sets are judged unexpected in
    // this BUGS=all run, so they are notes, not tests.
    expect(r.notes).toContain(
      '"negative quantity" on /products/1: judged unexpected (accepted-invalid)',
    );
    expect(r.code).toMatchSnapshot();
  });
});
