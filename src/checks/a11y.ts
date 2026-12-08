import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from 'playwright';
import type { Finding } from '../core/types.js';

/** The parts of an axe violation the check reads (a subset of axe-core's `Result`). */
export interface AxeViolation {
  id: string;
  impact?: string | null;
  help: string;
  helpUrl: string;
  nodes: { target: unknown[] }[];
}

const MAX_TARGETS = 3;

function selector(target: unknown[]): string {
  // A target is a list of selectors (more than one only for iframes / shadow DOM).
  return target.map((t) => (Array.isArray(t) ? t.join(' ') : String(t))).join(' ');
}

/**
 * Run axe once on the page with the given tags; returns the violations. Legacy mode runs
 * `axe.run()` inside the page: the default mode opens a helper page in the same context for
 * `finishRun`, and the crawler's guard closes every new page at once (popups and new tabs).
 * The cost is that cross-origin iframes aren't analysed.
 */
export async function runAxe(page: Page, tags: readonly string[]): Promise<AxeViolation[]> {
  const results = await new AxeBuilder({ page })
    .withTags([...tags])
    .setLegacyMode()
    .analyze();
  return results.violations;
}

/**
 * CHK-5: one `a11y` finding per violated rule on the page. Evidence: rule id, impact, help text
 * and URL, the node count and the first 3 target selectors. Ordered by rule id.
 */
export function fromAxe(violations: readonly AxeViolation[]): Finding[] {
  return [...violations]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((v) => ({
      type: 'a11y' as const,
      title: `a11y ${v.id}: ${v.help}`,
      // No plural in the message: "1 element" vs "4 elements" would split the group (CHK-7).
      message: `${v.help} (elements affected: ${v.nodes.length}).`,
      evidence: {
        ruleId: v.id,
        impact: v.impact ?? 'unknown',
        help: v.help,
        helpUrl: v.helpUrl,
        nodes: v.nodes.length,
        targets: v.nodes.slice(0, MAX_TARGETS).map((n) => selector(n.target)),
      },
    }));
}
