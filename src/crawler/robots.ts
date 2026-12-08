// A deliberately small robots.txt reader (CR-8): only the `User-agent: *` group's Disallow rules,
// with `*` wildcards and a trailing `$` anchor. Allow lines are ignored, which errs on the side of
// crawling less.

/** Disallow rules that apply to every user agent (`User-agent: *`). */
export function parseRobots(txt: string): string[] {
  const rules: string[] = [];
  let agents: string[] = [];
  let inRules = false; // a rule line ends the run of User-agent lines that opens a group
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m?.[1]) continue;
    const field = m[1].toLowerCase();
    const value = (m[2] ?? '').trim();
    if (field === 'user-agent') {
      if (inRules) {
        agents = [];
        inRules = false;
      }
      agents.push(value);
      continue;
    }
    inRules = true;
    if (field === 'disallow' && value !== '' && agents.includes('*')) rules.push(value);
  }
  return rules;
}

function ruleToRegExp(rule: string): RegExp {
  const anchored = rule.endsWith('$');
  const body = (anchored ? rule.slice(0, -1) : rule)
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

/** True if a path (with query string) is disallowed by any of the rules. */
export function isDisallowed(pathAndQuery: string, rules: readonly string[]): boolean {
  return rules.some((r) => ruleToRegExp(r).test(pathAndQuery));
}

/** Fetch and parse `<origin>/robots.txt`. Any failure or non-200 answer means "no rules". */
export async function fetchRobots(origin: string, timeoutMs = 5000): Promise<string[]> {
  try {
    const res = await fetch(new URL('/robots.txt', origin), {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok ? parseRobots(await res.text()) : [];
  } catch {
    return [];
  }
}
