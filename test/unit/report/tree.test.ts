import { describe, expect, it } from 'vitest';
import { pageTree, type TreeNode } from '../../../src/report/tree.js';
import { page } from '../../fixtures/report/result.js';

const shape = (nodes: TreeNode[]): unknown =>
  nodes.map((n) => (n.children.length ? { [n.page.id]: shape(n.children) } : n.page.id));

describe('pageTree', () => {
  it('nests children under their parent in visit order', () => {
    const pages = [
      page('r', '/', { parentId: undefined }),
      page('a', '/a', { parentId: 'r' }),
      page('b', '/b', { parentId: 'r' }),
      page('c', '/a/c', { parentId: 'a' }),
    ];
    expect(shape(pageTree(pages))).toEqual([{ r: [{ a: ['c'] }, 'b'] }]);
  });

  it('makes pages with an unknown parent roots', () => {
    expect(shape(pageTree([page('x', '/x', { parentId: 'gone' }), page('y', '/y')]))).toEqual([
      'x',
      'y',
    ]);
  });

  it('places each page once even with a self-parent or duplicate ids', () => {
    const pages = [page('s', '/s', { parentId: 's' }), page('s', '/s2', { parentId: 's' })];
    expect(shape(pageTree(pages))).toEqual(['s']);
  });

  it('is empty for no pages', () => {
    expect(pageTree([])).toEqual([]);
  });
});
