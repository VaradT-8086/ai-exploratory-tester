import type { PageRecord } from '../core/types.js';

/** One site-map node: a page and the pages first reached from it, in visit order. */
export interface TreeNode {
  page: PageRecord;
  children: TreeNode[];
}

/**
 * The site map as a forest by `parentId`, children in visit order. A page whose parent isn't in
 * the list becomes a root. Each page appears once, even if a hand-edited file has parent cycles.
 */
export function pageTree(pages: readonly PageRecord[]): TreeNode[] {
  const ids = new Set(pages.map((p) => p.id));
  const children = new Map<string, PageRecord[]>();
  const roots: PageRecord[] = [];
  for (const p of pages) {
    if (p.parentId !== undefined && p.parentId !== p.id && ids.has(p.parentId)) {
      const list = children.get(p.parentId) ?? [];
      list.push(p);
      children.set(p.parentId, list);
    } else roots.push(p);
  }
  const placed = new Set<string>();
  // Checked as each node is built, so a repeated id is placed only once.
  const build = (list: readonly PageRecord[]): TreeNode[] => {
    const out: TreeNode[] = [];
    for (const p of list) {
      if (placed.has(p.id)) continue;
      placed.add(p.id);
      out.push({ page: p, children: build(children.get(p.id) ?? []) });
    }
    return out;
  };
  return build(roots);
}
