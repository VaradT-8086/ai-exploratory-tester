import type { Locator, Page } from 'playwright';
import type { ReachKind } from '../core/types.js';
import { inScope, type ScopeRules } from '../core/url.js';
import type { DenyTarget } from './denylist.js';

/** An element the crawler could follow (a link) or interact with (everything else). */
export interface Candidate extends DenyTarget {
  kind: ReachKind;
  /** Accessible name (also `DenyTarget.label`). */
  label: string;
  /** Absolute href, for links. */
  href?: string;
  /** Locator that resolves again after a re-render (role + exact name + index). */
  locator: Locator;
  /** Human-readable description, e.g. `button "More"`. */
  describe: string;
  /** Has `aria-haspopup`: a hover may open it when a click doesn't. */
  hasPopup: boolean;
  /** Position in document order, used as the last sort key. */
  domIndex: number;
  submitInForm: boolean;
}

/** A visible in-scope link on the page. */
export interface FoundLink {
  url: string;
  label: string;
  kind: ReachKind;
  /** Index among the page's `a[href]` elements. */
  domIndex: number;
}

interface RawLink {
  href: string;
  label: string;
  role: string | null;
  visible: boolean;
  domIndex: number;
}

interface RawControl {
  path: string;
  domIndex: number;
  text: string;
  formaction?: string;
  submitInForm: boolean;
  hasPopup: boolean;
  isLink: boolean;
}

const ROLES = ['button', 'menuitem', 'tab'] as const;
type Role = (typeof ROLES)[number];
// Elements that announce a popup or a collapsed state but have no button/menuitem/tab role.
const EXTRA_SELECTOR = '[aria-haspopup], [aria-expanded="false"]';

const clean = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();

/** All visible, in-scope `a[href]` links in document order (CR-2). Hidden links are skipped. */
export async function visibleLinks(page: Page, scope: ScopeRules): Promise<FoundLink[]> {
  const raw = await page.evaluate((): RawLink[] =>
    Array.from(document.querySelectorAll('a[href]')).map((a, domIndex) => {
      const el = a as HTMLAnchorElement;
      return {
        href: el.href,
        label: el.getAttribute('aria-label') ?? el.innerText ?? el.textContent ?? '',
        role: el.getAttribute('role'),
        visible: el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
        domIndex,
      };
    }),
  );
  return raw
    .filter((l) => l.visible && inScope(l.href, scope))
    .map((l): FoundLink => ({
      url: l.href,
      label: clean(l.label),
      kind: l.role === 'menuitem' ? 'menu' : 'link',
      domIndex: l.domIndex,
    }));
}

/** Runs in the page: facts about one element that Playwright locators don't expose. */
function describeElement(el: Element): RawControl {
  const all = Array.from(document.querySelectorAll('*'));
  const parts: string[] = [];
  for (let n: Element | null = el; n && n !== document.documentElement; n = n.parentElement) {
    const parent: Element | null = n.parentElement;
    parts.unshift(`${n.tagName}:${parent ? Array.from(parent.children).indexOf(n) : 0}`);
  }
  const form = el.closest('form');
  const tag = el.tagName;
  const type = (el.getAttribute('type') ?? '').toLowerCase();
  const isSubmit =
    (tag === 'BUTTON' && (type === '' || type === 'submit')) ||
    (tag === 'INPUT' && (type === 'submit' || type === 'image'));
  return {
    path: parts.join('/'),
    domIndex: all.indexOf(el),
    text: (el as HTMLElement).innerText ?? el.textContent ?? '',
    formaction: el.getAttribute('formaction') ?? undefined,
    submitInForm: Boolean(form) && isSubmit,
    hasPopup: el.hasAttribute('aria-haspopup') && el.getAttribute('aria-haspopup') !== 'false',
    isLink: tag === 'A' && el.hasAttribute('href'),
  };
}

/** Accessible name from the first line of an aria snapshot, e.g. `- button "More" [expanded]`. */
export function nameFromSnapshot(snapshot: string): string | null {
  const first = snapshot.split('\n', 1)[0] ?? '';
  const m = /^- [\w-]+ "((?:[^"\\]|\\.)*)"/.exec(first);
  if (m?.[1] === undefined) return null;
  try {
    return JSON.parse(`"${m[1]}"`) as string;
  } catch {
    return m[1];
  }
}

const kindFor = (role: Role | 'other', hasPopup: boolean): ReachKind => {
  if (role === 'tab') return 'tab';
  if (role === 'menuitem' || hasPopup) return 'menu';
  return 'button';
};

async function usable(loc: Locator): Promise<boolean> {
  try {
    return (await loc.isVisible()) && (await loc.isEnabled({ timeout: 1000 }));
  } catch {
    return false;
  }
}

/**
 * Candidates on a loaded page (CR-2, CR-4): visible in-scope links, plus visible, enabled
 * buttons, menu items, tabs and popup/collapsed controls. Links come first in document order,
 * then controls in label order. Nothing is filtered by the denylist here: the caller does that,
 * so it can log what it skipped.
 */
export async function discover(page: Page, cfg: { scope: ScopeRules }): Promise<Candidate[]> {
  const links: Candidate[] = (await visibleLinks(page, cfg.scope)).map((l) => ({
    kind: l.kind,
    label: l.label,
    href: l.url,
    // Links are followed with goto, never clicked; the locator is only for reference.
    locator: page.locator('a[href]').nth(l.domIndex),
    describe: `link "${l.label}"`,
    hasPopup: false,
    domIndex: l.domIndex,
    submitInForm: false,
  }));

  const controls: Candidate[] = [];
  const seenPaths = new Set<string>();

  for (const role of ROLES) {
    const all = page.getByRole(role);
    const count = await all.count();
    const nameCounts = new Map<string, number>();
    for (let i = 0; i < count; i++) {
      const loc = all.nth(i);
      let facts: RawControl;
      let name: string;
      try {
        facts = await loc.evaluate(describeElement);
        name = nameFromSnapshot(await loc.ariaSnapshot({ timeout: 1000 })) ?? clean(facts.text);
      } catch {
        continue; // detached between count() and now
      }
      // Index among same-role, same-name elements, so the locator stays unique.
      const k = nameCounts.get(name) ?? 0;
      nameCounts.set(name, k + 1);
      // Links (including menuitem links) are followed by URL, never clicked.
      if (facts.isLink || seenPaths.has(facts.path)) continue;
      seenPaths.add(facts.path);
      if (!(await usable(loc))) continue;
      controls.push({
        kind: kindFor(role, facts.hasPopup),
        label: name,
        text: clean(facts.text),
        ...(facts.formaction !== undefined && { formaction: facts.formaction }),
        locator: page.getByRole(role, { name, exact: true }).nth(k),
        describe: `${role} "${name}"`,
        hasPopup: facts.hasPopup,
        domIndex: facts.domIndex,
        submitInForm: facts.submitInForm,
      });
    }
  }

  const extra = page.locator(EXTRA_SELECTOR);
  const extraCount = await extra.count();
  for (let i = 0; i < extraCount; i++) {
    const loc = extra.nth(i);
    let facts: RawControl;
    try {
      facts = await loc.evaluate(describeElement);
    } catch {
      continue;
    }
    if (facts.isLink || seenPaths.has(facts.path)) continue;
    seenPaths.add(facts.path);
    if (!(await usable(loc))) continue;
    const label = clean(facts.text);
    controls.push({
      kind: kindFor('other', facts.hasPopup),
      label,
      text: label,
      ...(facts.formaction !== undefined && { formaction: facts.formaction }),
      locator: loc,
      describe: `element "${label}"`,
      hasPopup: facts.hasPopup,
      domIndex: facts.domIndex,
      submitInForm: facts.submitInForm,
    });
  }

  controls.sort(byLabelOrder);
  return [...links, ...controls];
}

/** Label order: label, then kind, then document position. */
export function byLabelOrder(
  a: Pick<Candidate, 'label' | 'kind' | 'domIndex'>,
  b: Pick<Candidate, 'label' | 'kind' | 'domIndex'>,
): number {
  if (a.label !== b.label) return a.label < b.label ? -1 : 1;
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  return a.domIndex - b.domIndex;
}
