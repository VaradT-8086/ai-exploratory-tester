import { describe, expect, it } from 'vitest';
import { denyReason, isDenied, type DenyTarget } from '../../../src/crawler/denylist.js';

// The default denylist from section 7, compiled the way the config loader does it.
const DENY = ['delete', 'remove', 'log ?out', 'sign ?out', 'pay now', 'cancel', 'unsubscribe'].map(
  (s) => new RegExp(s, 'i'),
);

const t = (label: string, extra: Partial<DenyTarget> = {}): DenyTarget => ({ label, ...extra });

describe('isDenied', () => {
  it.each([
    ['Delete account'],
    ['DELETE ACCOUNT'],
    ['delete'],
    ['Remove item'],
    ['Log out'],
    ['Logout'],
    ['Sign out'],
    ['signout'],
    ['Pay now'],
    ['Cancel order'],
    ['Unsubscribe from emails'],
  ])('denies the label %j', (label) => {
    expect(isDenied(t(label), DENY)).toBe(true);
  });

  it.each([['More'], ['Products'], ['Settings'], ['Press'], ['Add to cart'], ['Pay'], ['']])(
    'allows the label %j',
    (label) => {
      expect(isDenied(t(label), DENY)).toBe(false);
    },
  );

  it('checks the inner text when the accessible name is harmless', () => {
    expect(isDenied(t('Danger', { text: 'Delete account' }), DENY)).toBe(true);
  });

  it('checks the href', () => {
    expect(isDenied(t('Bye', { href: 'http://localhost:3000/account?action=logout' }), DENY)).toBe(
      true,
    );
  });

  it('checks the formaction', () => {
    expect(isDenied(t('Go', { formaction: '/api/account/delete' }), DENY)).toBe(true);
  });

  it('denies a submit button inside a form whatever its label', () => {
    expect(isDenied(t('Sign up', { submitInForm: true }), DENY)).toBe(true);
    expect(isDenied(t('Sign up', { submitInForm: true }), [])).toBe(true);
  });

  it('allows everything else with an empty denylist', () => {
    expect(isDenied(t('Delete account'), [])).toBe(false);
  });

  it('is not fooled by stateful global regexes', () => {
    const g = [/delete/gi];
    expect(isDenied(t('Delete account'), g)).toBe(true);
    expect(isDenied(t('Delete account'), g)).toBe(true);
  });
});

describe('denyReason', () => {
  it('names the field and regex that matched', () => {
    expect(denyReason(t('Delete account'), DENY)).toBe('label matches /delete/i');
    expect(denyReason(t('Go', { href: '/logout' }), DENY)).toBe('href matches /log ?out/i');
  });
  it('reports the form rule first', () => {
    expect(denyReason(t('Delete', { submitInForm: true }), DENY)).toBe(
      'submit button inside a form',
    );
  });
  it('is null when allowed', () => {
    expect(denyReason(t('More'), DENY)).toBeNull();
  });
});
