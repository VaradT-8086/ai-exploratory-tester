// The action in progress on a page, e.g. 'menu: More'. Checks (M2) read it to attribute API
// failures to the click that caused them. A WeakMap, not a property on the page object, so it
// can't collide with Playwright internals and disappears with the page.
const actions = new WeakMap<object, string>();

/** Record (or clear, with undefined) the action currently running on a page. */
export function setCurrentAction(page: object, label: string | undefined): void {
  if (label === undefined) actions.delete(page);
  else actions.set(page, label);
}

/** The action currently running on a page, if any. */
export function currentAction(page: object): string | undefined {
  return actions.get(page);
}
