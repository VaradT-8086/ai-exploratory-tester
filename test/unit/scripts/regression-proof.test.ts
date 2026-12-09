import { describe, expect, it } from 'vitest';
import type { Flow, FlowTest } from '../../../src/core/types.js';
import { formatRows, isRelated, judgeRow } from '../../../scripts/regression-proof.js';

const t = (name: string, values: Record<string, string>, ok = true): FlowTest => ({
  name,
  ok,
  values,
});
const SIGNUP = {
  Name: 'Jane',
  Email: 'j@x.test',
  Password: 'pw-123456789',
  'Confirm password': 'pw-123456789',
};

describe('isRelated (by input values, not names)', () => {
  it('B11: a password empty while the other fields are filled', () => {
    expect(isRelated('B11', t('a', { ...SIGNUP, Password: '', 'Confirm password': '' }))).toBe(
      true,
    );
    expect(isRelated('B11', t('a', { ...SIGNUP, Password: '' }))).toBe(true);
    // Everything empty: the name check rejects it whatever the password rule does.
    expect(
      isRelated('B11', t('a', { Name: '', Email: '', Password: '', 'Confirm password': '' })),
    ).toBe(false);
    expect(isRelated('B11', t('a', SIGNUP))).toBe(false);
  });

  it('B12: a name over 255 characters', () => {
    expect(isRelated('B12', t('a', { ...SIGNUP, Name: 'x'.repeat(256) }))).toBe(true);
    expect(isRelated('B12', t('a', { ...SIGNUP, Name: 'x'.repeat(255) }))).toBe(false);
    expect(isRelated('B12', t('a', { ...SIGNUP, Email: 'x'.repeat(300) }))).toBe(false);
  });

  it('B14: a quantity of 0 or less', () => {
    expect(isRelated('B14', t('a', { Quantity: '0' }))).toBe(true);
    expect(isRelated('B14', t('a', { Quantity: '-5' }))).toBe(true);
    expect(isRelated('B14', t('a', { Quantity: '' }))).toBe(false);
    expect(isRelated('B14', t('a', { Quantity: '999' }))).toBe(false);
    expect(isRelated('B14', t('a', { 'Card number': '-1' }))).toBe(false);
  });
});

describe('judgeRow', () => {
  const flow: Flow = {
    kind: 'signup',
    formIds: [],
    startUrl: '/',
    verified: true,
    tests: [
      t('happy', SIGNUP),
      t('pw empty', { ...SIGNUP, Password: '', 'Confirm password': '' }),
      t('invalid email', { ...SIGNUP, Email: 'nope' }),
      t('dropped', SIGNUP, false),
    ],
  };
  const run = (failed: string[]) => ({
    tests: ['happy', 'pw empty', 'invalid email'].map((name) => ({
      name,
      ok: !failed.includes(name),
    })),
  });

  it('clean and control rows must be all green', () => {
    expect(judgeRow(flow, 'clean', 'none', run([])).ok).toBe(true);
    expect(judgeRow(flow, 'control', 'B01', run(['happy']))).toMatchObject({
      ok: false,
      why: '1 failed',
    });
  });

  it('a bug row is right only when a related test is among the failures', () => {
    expect(judgeRow(flow, 'bug', 'B11', run(['pw empty']))).toMatchObject({
      ok: true,
      related: ['pw empty'],
    });
    expect(judgeRow(flow, 'bug', 'B11', run(['invalid email']))).toMatchObject({
      ok: false,
      why: 'only unrelated tests failed',
    });
    expect(judgeRow(flow, 'bug', 'B11', run([]))).toMatchObject({
      ok: false,
      why: 'nothing failed',
    });
    expect(judgeRow(flow, 'bug', 'B12', run(['happy']))).toMatchObject({
      ok: false,
      why: 'no related test',
    });
  });

  it('a run whose test count differs from the spec, or that did not run, is wrong', () => {
    expect(judgeRow(flow, 'clean', 'none', { tests: [{ name: 'happy', ok: true }] }).ok).toBe(
      false,
    );
    expect(judgeRow(flow, 'bug', 'B11', { tests: [], error: 'boom' })).toMatchObject({
      ok: false,
      why: 'the spec did not run: boom',
    });
  });

  it('formats a table with related failures starred', () => {
    const text = formatRows([judgeRow(flow, 'bug', 'B11', run(['pw empty', 'invalid email']))]);
    expect(text).toContain(
      '| signup | bug | B11 | 2 failed | ★ pw empty<br>invalid email | OK: caught by 1 related |',
    );
    expect(text).toContain('1 rows, 0 wrong.');
  });
});
