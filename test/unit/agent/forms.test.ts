import { describe, expect, it } from 'vitest';
import {
  classify,
  formId,
  FormQueue,
  isSearch,
  skipReason,
  type FormCandidate,
  type FormKind,
  type RawForm,
} from '../../../src/agent/forms.js';

const f = (
  fields: [label: string, type?: string, name?: string, autocomplete?: string][],
  submit?: string,
  extra: Partial<RawForm> = {},
): RawForm => ({
  source: 'form',
  fields: fields.map(([label, type = 'text', name, autocomplete]) => ({
    label,
    role: 'textbox',
    required: true,
    type,
    ...(name && { name }),
    ...(autocomplete && { autocomplete }),
  })),
  ...(submit && { submit }),
  roleSearch: false,
  ...extra,
});
const ZOO = 'http://localhost:3000';

describe('classify (bug-zoo forms and common shapes)', () => {
  it.each<[string, RawForm, string, FormKind]>([
    [
      'zoo signup',
      f(
        [['Name'], ['Email', 'email'], ['Password', 'password'], ['Confirm password', 'password']],
        'Sign up',
      ),
      '/signup',
      'signup',
    ],
    [
      'zoo login',
      f(
        [
          ['Email', 'email'],
          ['Password', 'password'],
        ],
        'Log in',
      ),
      '/login',
      'login',
    ],
    [
      'zoo checkout',
      f(
        [['Full name'], ['Email', 'email'], ['Address', 'textarea'], ['Card number']],
        'Place order',
      ),
      '/checkout',
      'checkout',
    ],
    [
      'zoo add to cart',
      f([['Quantity', 'number', 'qty']], 'Add to cart'),
      '/products/1',
      'add-to-cart',
    ],
    [
      'zoo contact',
      f([['Name'], ['Email', 'email'], ['Message', 'textarea']], 'Send message'),
      '/contact',
      'contact',
    ],
    ['zoo search', f([['Search products', 'search', 'q']], 'Search'), '/search', 'search'],
    [
      'signup by new-password',
      f(
        [
          ['Email', 'email'],
          ['Password', 'password', 'pw', 'new-password'],
        ],
        'Continue',
      ),
      '/start',
      'signup',
    ],
    ['newsletter', f([['Email', 'email'], ['First name']], 'Subscribe'), '/', 'other'],
  ])('%s → %s', (_, form, path, kind) => {
    expect(classify(form, ZOO + path)).toBe(kind);
  });

  it('a one-field form is search only when it looks like search', () => {
    expect(isSearch(f([['Coupon']], 'Apply'))).toBe(false);
    expect(isSearch(f([['Find'], ['Where']], 'Search'))).toBe(false);
    expect(isSearch(f([['Keywords']], 'Go', { roleSearch: true }))).toBe(true);
    expect(isSearch(f([['Keywords', 'text', 'q']], 'Go'))).toBe(true);
  });
});

describe('skipReason', () => {
  const opts = { denyRe: [/delete/i, /log ?out/i], flows: ['search' as const] };
  it('skips forms whose submit or action is denylisted', () => {
    expect(skipReason(f([['Reason']], 'Delete account'), opts)).toMatch(/delete/);
    expect(skipReason(f([['Reason']], 'Confirm', { action: '/account/delete' }), opts)).toMatch(
      /delete/,
    );
    expect(skipReason(f([['Name']], 'Save'), opts)).toBeNull();
  });
  it('skips a lone search box unless the search flow is on', () => {
    const search = f([['Search', 'search']], 'Go');
    expect(skipReason(search, opts)).toBeNull();
    expect(skipReason(search, { ...opts, flows: [] })).toBe('search flow not enabled');
  });
  it('resets global regexes between tests', () => {
    const g = /delete/gi;
    const o = { denyRe: [g], flows: [] };
    expect(skipReason(f([['x']], 'Delete'), o)).not.toBeNull();
    expect(skipReason(f([['x']], 'Delete'), o)).not.toBeNull();
  });
});

describe('formId', () => {
  const fields = [
    { label: 'Quantity', role: 'spinbutton', required: true },
    { label: 'Colour', role: 'combobox', required: false },
  ];
  it('is the same for every product page and for any field order', () => {
    expect(formId(`${ZOO}/products/1`, fields)).toBe(
      formId(`${ZOO}/products/5`, [...fields].reverse()),
    );
  });
  it('differs by route pattern and by labels', () => {
    expect(formId(`${ZOO}/products/1`, fields)).not.toBe(formId(`${ZOO}/cart`, fields));
    expect(formId(`${ZOO}/products/1`, fields)).not.toBe(
      formId(`${ZOO}/products/1`, fields.slice(1)),
    );
  });
});

describe('FormQueue', () => {
  const cand = (id: string, kind: FormKind): FormCandidate => ({
    kind,
    record: { id, pageId: 'p', url: ZOO, fields: [], actionLog: [], results: [] },
  });

  it('dedupes by id, orders by priority then discovery, and caps', () => {
    const q = new FormQueue();
    expect(q.add([cand('s', 'search'), cand('c', 'contact'), cand('l', 'login')])).toBe(3);
    expect(q.add([cand('c', 'contact'), cand('a', 'add-to-cart'), cand('o', 'other')])).toBe(2);
    expect(q.add([cand('u', 'signup'), cand('k', 'checkout'), cand('c2', 'contact')])).toBe(3);
    expect(q.size).toBe(8);
    expect(q.selected(10).map((c) => c.record.id)).toEqual([
      'u',
      'k',
      'l',
      'a',
      'c',
      'c2',
      's',
      'o',
    ]);
    expect(q.selected(3).map((c) => c.kind)).toEqual(['signup', 'checkout', 'login']);
    expect(q.selected(0)).toEqual([]);
  });
});
