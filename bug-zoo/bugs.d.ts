// Types for bugs.js, so the TypeScript tests can import it.
export interface BugRef {
  id: string;
  slug: string;
}
export const BUGS: BugRef[];
export function parseBugs(value: string | undefined): Set<string>;
export function on(idOrSlug: string, set?: Set<string>): boolean;
export function enabledIds(set?: Set<string>): string[];
