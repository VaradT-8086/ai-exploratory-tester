import { describe, expect, it } from 'vitest';
import { currentAction, setCurrentAction } from '../../../src/core/action.js';

describe('currentAction', () => {
  it('is undefined until set', () => {
    expect(currentAction({})).toBeUndefined();
  });
  it('is per page object', () => {
    const a = {};
    const b = {};
    setCurrentAction(a, 'menu: More');
    expect(currentAction(a)).toBe('menu: More');
    expect(currentAction(b)).toBeUndefined();
  });
  it('can be replaced and cleared', () => {
    const p = {};
    setCurrentAction(p, 'tab: Orders');
    setCurrentAction(p, 'button: Zebra');
    expect(currentAction(p)).toBe('button: Zebra');
    setCurrentAction(p, undefined);
    expect(currentAction(p)).toBeUndefined();
  });
});
