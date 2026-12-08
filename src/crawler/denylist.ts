/** What the denylist looks at for one element (CR-5). */
export interface DenyTarget {
  /** Accessible name. */
  label: string;
  /** Visible text (innerText), if it differs from the name. */
  text?: string;
  href?: string;
  formaction?: string;
  /** A submit control inside a form. Forms belong to the agent, never the crawler. */
  submitInForm?: boolean;
}

/**
 * Why the element must not be clicked, or null if it may be. Checks the submit-in-form rule,
 * then the denylist regexes against the label, text, href and formaction, in that order.
 */
export function denyReason(t: DenyTarget, denyRe: readonly RegExp[]): string | null {
  if (t.submitInForm) return 'submit button inside a form';
  const fields: [string, string | undefined][] = [
    ['label', t.label],
    ['text', t.text],
    ['href', t.href],
    ['formaction', t.formaction],
  ];
  for (const [field, value] of fields) {
    if (!value) continue;
    for (const re of denyRe) {
      // Reset in case a caller passed a global/sticky regex: `test` would be stateful otherwise.
      re.lastIndex = 0;
      if (re.test(value)) return `${field} matches ${String(re)}`;
    }
  }
  return null;
}

/** True if the element matches the destructive-action denylist or is a form submit. */
export function isDenied(t: DenyTarget, denyRe: readonly RegExp[]): boolean {
  return denyReason(t, denyRe) !== null;
}
