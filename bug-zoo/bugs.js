// Bug switches. BUGS is "all" (default), "none", or a comma list of IDs or slugs (case-insensitive).
import { readFileSync } from 'node:fs';

const answerKey = JSON.parse(readFileSync(new URL('./bugs.json', import.meta.url), 'utf8'));

/** Every bug in the answer key: { id, slug }. */
export const BUGS = answerKey.bugs.map(({ id, slug }) => ({ id, slug }));

function resolveId(token) {
  const t = token.trim().toLowerCase();
  const bug = BUGS.find((b) => b.id.toLowerCase() === t || b.slug === t);
  if (!bug) {
    const known = BUGS.map((b) => `${b.id} (${b.slug})`).join(', ');
    throw new Error(`Unknown bug "${token.trim()}". Known bugs: ${known}`);
  }
  return bug.id;
}

/** Parse a BUGS value into the set of enabled bug IDs. Unset or empty means "all". */
export function parseBugs(value) {
  const v = (value ?? '').trim();
  if (v === '' || v.toLowerCase() === 'all') return new Set(BUGS.map((b) => b.id));
  if (v.toLowerCase() === 'none') return new Set();
  return new Set(
    v
      .split(',')
      .filter((t) => t.trim() !== '')
      .map(resolveId),
  );
}

const enabled = parseBugs(process.env.BUGS);

/** True if the bug (by ID or slug) is switched on. Throws on unknown names to catch typos. */
export function on(idOrSlug, set = enabled) {
  return set.has(resolveId(idOrSlug));
}

/** IDs of the bugs that are switched on, in answer-key order. */
export function enabledIds(set = enabled) {
  return BUGS.map((b) => b.id).filter((id) => set.has(id));
}
