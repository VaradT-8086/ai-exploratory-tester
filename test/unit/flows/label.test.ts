import { describe, expect, it } from 'vitest';
import type { FlowKind, FormField, FormRecord, PageRecord } from '../../../src/core/types.js';
import { labelFlows, labelForm, scoreFlow } from '../../../src/flows/label.js';

const field = (label: string, type?: string, role = 'textbox'): FormField => ({
  label,
  role,
  required: true,
  ...(type && { type }),
});

let n = 0;
const form = (
  p: string,
  fields: FormField[],
  opts: { flow?: FlowKind; submit?: string; pageId?: string; id?: string } = {},
): FormRecord => ({
  id: opts.id ?? `f${++n}`,
  pageId: opts.pageId ?? `p${n}`,
  url: `http://localhost:3000${p}`,
  fields,
  ...(opts.flow && { plan: { purpose: 'x', flow: opts.flow, sets: [] } }),
  actionLog: opts.submit
    ? [
        {
          tool: 'browser_click',
          args: { target: 'e1' },
          ok: true,
          summary: '',
          ms: 1,
          code: [`await page.getByRole('button', { name: '${opts.submit}' }).click();`],
        },
      ]
    : [],
  results: [],
});

const page = (id: string, parentId?: string): PageRecord => ({
  id,
  url: `http://localhost:3000/${id}`,
  pattern: `/${id}`,
  title: id,
  depth: 0,
  ...(parentId && { parentId }),
  reachedBy: { kind: 'link', label: id },
  status: 200,
  loadMs: 1,
  formIds: [],
  issueIds: [],
});

const SIGNUP = [
  field('Name'),
  field('Email', 'email'),
  field('Password', 'password'),
  field('Confirm password', 'password'),
];
const LOGIN = [field('Email', 'email'), field('Password', 'password')];
const CHECKOUT = [
  field('Full name'),
  field('Email', 'email'),
  field('Address'),
  field('Card number'),
];
const QTY = [field('Quantity', 'number', 'spinbutton')];
const SEARCH = [field('Search products', 'search', 'searchbox')];
const CONTACT = [field('name'), field('email'), field('message', 'textarea')];

describe('scoreFlow / labelForm', () => {
  it('bug-zoo signup: URL + fields + plan = 7', () => {
    expect(scoreFlow('signup', form('/signup', SIGNUP, { flow: 'signup' }))).toBe(7);
    expect(labelForm(form('/signup', SIGNUP, { flow: 'signup' }))).toEqual({
      kind: 'signup',
      score: 7,
    });
  });

  it('bug-zoo login, checkout and search score 7', () => {
    expect(labelForm(form('/login', LOGIN, { flow: 'login' }))?.score).toBe(7);
    expect(labelForm(form('/checkout', CHECKOUT, { flow: 'checkout' }))?.kind).toBe('checkout');
    expect(labelForm(form('/search', SEARCH, { flow: 'search' }))).toEqual({
      kind: 'search',
      score: 7,
    });
  });

  it('add-to-cart on a product page has no URL keyword: fields + plan = 5', () => {
    expect(labelForm(form('/products/1', QTY, { flow: 'add-to-cart' }))).toEqual({
      kind: 'add-to-cart',
      score: 5,
    });
  });

  it('the recorded "Add to basket" submit is a field-set signal without a quantity field', () => {
    expect(labelForm(form('/item', [field('Size')], { submit: 'Add to basket' }))).toEqual({
      kind: 'add-to-cart',
      score: 3,
    });
  });

  it('a contact form gets no flow', () => {
    expect(labelForm(form('/contact', CONTACT))).toBeUndefined();
  });

  it('the plan flow alone (2) or a URL keyword alone (2) is below the threshold', () => {
    expect(labelForm(form('/x', CONTACT, { flow: 'signup' }))).toBeUndefined();
    expect(labelForm(form('/register', CONTACT))).toBeUndefined();
  });

  it('URL keyword + plan flow (4) is enough without matching fields', () => {
    expect(labelForm(form('/register', CONTACT, { flow: 'signup' }))?.score).toBe(4);
  });

  it('fields alone (3) are enough', () => {
    expect(labelForm(form('/x', LOGIN))).toEqual({ kind: 'login', score: 3 });
  });

  it('Juice Shop hash routes: #/register is signup, #/login is login', () => {
    const reg = [
      field('Email'),
      field('Password', 'password'),
      field('Repeat Password', 'password'),
      field('Answer'),
    ];
    expect(labelForm(form('/#/register', reg))).toEqual({ kind: 'signup', score: 5 });
    expect(labelForm(form('/#/login', LOGIN))).toEqual({ kind: 'login', score: 5 });
  });

  it('the strongest signal wins over a weaker one (signup fields on a login URL)', () => {
    // login: URL 2; signup: fields 3 + plan 2.
    expect(labelForm(form('/login', SIGNUP, { flow: 'signup' }))?.kind).toBe('signup');
  });

  it('scores add up per kind and the higher total wins', () => {
    // signup: URL 2; login: fields 3 + plan 2 = 5.
    expect(labelForm(form('/signup', LOGIN, { flow: 'login' }))).toEqual({
      kind: 'login',
      score: 5,
    });
    // signup: URL 2 + plan 2 = 4; login: URL 2.
    expect(labelForm(form('/login/register', CONTACT, { flow: 'signup' }))?.kind).toBe('signup');
    // signup: plan 2; login: URL 2 → both below the threshold.
    expect(labelForm(form('/login', CONTACT, { flow: 'signup' }))).toBeUndefined();
  });

  it('an exact score tie is broken by priority', () => {
    // checkout: URL 2 + fields 3 = 5; login: fields 3 + plan 2 = 5 → checkout (higher priority).
    const f = form('/checkout', [...LOGIN, field('Address'), field('Card number')], {
      flow: 'login',
    });
    expect(scoreFlow('checkout', f)).toBe(5);
    expect(scoreFlow('login', f)).toBe(5);
    expect(labelForm(f)?.kind).toBe('checkout');
  });

  it('disabled kinds are never chosen', () => {
    const f = form('/search', SEARCH, { flow: 'search' });
    expect(labelForm(f, ['signup', 'login'])).toBeUndefined();
  });
});

describe('labelFlows', () => {
  it('bug-zoo: signup, checkout chained with add-to-cart, login, search; contact none', () => {
    const pages = ['home', 'p1', 'signup', 'login', 'contact', 'search', 'cart', 'checkout'];
    const pageRecs = pages.map((id) =>
      page(id, id === 'home' ? undefined : id === 'checkout' ? 'cart' : 'home'),
    );
    const forms = [
      form('/signup', SIGNUP, { flow: 'signup', id: 'S', pageId: 'signup' }),
      form('/checkout', CHECKOUT, { flow: 'checkout', id: 'C', pageId: 'checkout' }),
      form('/login', LOGIN, { flow: 'login', id: 'L', pageId: 'login' }),
      form('/products/1', QTY, { flow: 'add-to-cart', id: 'A', pageId: 'p1' }),
      form('/contact', CONTACT, { id: 'K', pageId: 'contact' }),
      form('/search', SEARCH, { flow: 'search', id: 'Q', pageId: 'search' }),
    ];
    const flows = labelFlows(forms, pageRecs);
    expect(flows.map((f) => [f.kind, f.formIds])).toEqual([
      ['signup', ['S']],
      ['checkout', ['A', 'C']],
      ['login', ['L']],
      ['search', ['Q']],
    ]);
    expect(flows[1]).toMatchObject({
      startUrl: 'http://localhost:3000/products/1',
      verified: false,
    });
  });

  it('without a checkout form, add-to-cart is its own flow', () => {
    const flows = labelFlows(
      [form('/products/1', QTY, { flow: 'add-to-cart', id: 'A', pageId: 'p1' })],
      [page('p1')],
    );
    expect(flows.map((f) => [f.kind, f.formIds])).toEqual([['add-to-cart', ['A']]]);
  });

  it('prefers the add-to-cart form whose page is an ancestor of the checkout page', () => {
    const pages = [page('home'), page('p1', 'home'), page('p2', 'home'), page('co', 'p2')];
    const flows = labelFlows(
      [
        form('/products/1', QTY, { flow: 'add-to-cart', id: 'A1', pageId: 'p1' }),
        form('/products/2', QTY, { flow: 'add-to-cart', id: 'A2', pageId: 'p2' }),
        form('/checkout', CHECKOUT, { flow: 'checkout', id: 'C', pageId: 'co' }),
      ],
      pages,
    );
    expect(flows).toEqual([expect.objectContaining({ kind: 'checkout', formIds: ['A2', 'C'] })]);
  });

  it('chains even when parentId does not link them (bug-zoo: siblings under /)', () => {
    const pages = [page('home'), page('p1', 'home'), page('cart', 'home'), page('co', 'cart')];
    const flows = labelFlows(
      [
        form('/checkout', CHECKOUT, { flow: 'checkout', id: 'C', pageId: 'co' }),
        form('/products/1', QTY, { flow: 'add-to-cart', id: 'A', pageId: 'p1' }),
      ],
      pages,
    );
    expect(flows[0]?.formIds).toEqual(['A', 'C']);
  });

  it('one form per kind: the best score, then the earliest visited page', () => {
    const pages = [page('a'), page('b'), page('c')];
    const flows = labelFlows(
      [
        form('/b/login', LOGIN, { id: 'B', pageId: 'b' }), // 5
        form('/a/x', LOGIN, { id: 'A', pageId: 'a' }), // 3
        form('/c/login', LOGIN, { id: 'C', pageId: 'c' }), // 5, visited later
      ],
      pages,
    );
    expect(flows).toEqual([expect.objectContaining({ kind: 'login', formIds: ['B'] })]);
  });

  it('a form belongs to one flow only', () => {
    const flows = labelFlows([form('/signup', SIGNUP, { flow: 'signup', id: 'S' })], []);
    expect(flows.flatMap((f) => f.formIds)).toEqual(['S']);
  });

  it('respects tests.flows', () => {
    const forms = [
      form('/signup', SIGNUP, { flow: 'signup', id: 'S' }),
      form('/search', SEARCH, { flow: 'search', id: 'Q' }),
    ];
    expect(labelFlows(forms, [], ['signup']).map((f) => f.kind)).toEqual(['signup']);
  });

  it('is deterministic for any input order', () => {
    const forms = [
      form('/login', LOGIN, { flow: 'login', id: 'L', pageId: 'l' }),
      form('/signup', SIGNUP, { flow: 'signup', id: 'S', pageId: 's' }),
    ];
    const pages = [page('s'), page('l')];
    expect(labelFlows([...forms].reverse(), pages)).toEqual(labelFlows(forms, pages));
  });
});
