// Measuring tool (not a module, not a gate): match the issues in a results.json against the
// bug-zoo answer key and print what was found, what was missed and the false positives.
//
//   tsx scripts/score.ts [results.json] [bugs.json]     (npm run score)
//
// Exit code: 0 for any score; 2 only when a file can't be read or doesn't parse.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { Issue, IssueType, RunResult } from '../src/core/types.js';
import { pathOf } from '../src/core/url.js';

const ISSUE_TYPES = [
  'broken-link',
  'http-error',
  'api-failure',
  'console-error',
  'page-exception',
  'slow-page',
  'a11y',
  'form-unexpected',
  'llm-error',
] as const satisfies readonly IssueType[];

const MatchSchema = z.strictObject({
  /** One type, or a list meaning "any of these". */
  type: z.union([z.enum(ISSUE_TYPES), z.array(z.enum(ISSUE_TYPES)).min(1)]),
  /** Substring of a page path (+ query) the issue occurs on, or of its evidence URL(s). */
  urlPattern: z.string().min(1).optional(),
  /** Substring of the issue's title or message (case-sensitive). */
  messageIncludes: z.string().min(1).optional(),
  /** Exact axe rule id (`evidence.ruleId`). */
  axeRule: z.string().min(1).optional(),
});

const AnswerKeySchema = z.object({
  bugs: z.array(
    z.object({
      id: z.string(),
      slug: z.string(),
      phase: z.number().int(),
      description: z.string().optional(),
      match: MatchSchema,
    }),
  ),
  // Known benign issues; each must say why it is acceptable.
  expectedNoise: z.array(z.object({ match: MatchSchema, reason: z.string().min(1) })).default([]),
});

export type Match = z.infer<typeof MatchSchema>;
export type AnswerKey = z.infer<typeof AnswerKeySchema>;
export type Bug = AnswerKey['bugs'][number];

/** Validate a parsed bugs.json. Throws a ZodError naming the bad entry. */
export function parseAnswerKey(json: unknown): AnswerKey {
  return AnswerKeySchema.parse(json);
}

const safePath = (url: unknown): string[] => {
  if (typeof url !== 'string') return [];
  try {
    return [pathOf(url)];
  } catch {
    return [];
  }
};

/**
 * The paths `urlPattern` is matched against: every page the (grouped) issue occurs on, the
 * evidence URL (API call, broken link target, exception source…) and broken-link referrers.
 */
export function issuePaths(issue: Issue, pageUrls: ReadonlyMap<string, string>): string[] {
  const referrers = Array.isArray(issue.evidence.referrers) ? issue.evidence.referrers : [];
  return [
    ...issue.pageIds.flatMap((id) => safePath(pageUrls.get(id))),
    ...safePath(issue.evidence.url),
    ...referrers.flatMap(safePath),
  ];
}

/** True when the issue satisfies every field the match rule sets. */
export function matches(
  issue: Issue,
  match: Match,
  pageUrls: ReadonlyMap<string, string>,
): boolean {
  const types: readonly IssueType[] = Array.isArray(match.type) ? match.type : [match.type];
  if (!types.includes(issue.type)) return false;
  if (match.axeRule !== undefined && issue.evidence.ruleId !== match.axeRule) return false;
  if (
    match.messageIncludes !== undefined &&
    !issue.title.includes(match.messageIncludes) &&
    !issue.message.includes(match.messageIncludes)
  ) {
    return false;
  }
  if (match.urlPattern !== undefined) {
    const pattern = match.urlPattern;
    if (!issuePaths(issue, pageUrls).some((p) => p.includes(pattern))) return false;
  }
  return true;
}

export interface BugScore {
  bug: Bug;
  found: boolean;
  issues: Issue[];
}

export interface Score {
  bugs: BugScore[];
  /** Issues that match no bug (of any phase) and no expected-noise entry. */
  falsePositives: Issue[];
  /** Issues that match only an expected-noise entry, with its reason. */
  noise: { issue: Issue; reason: string }[];
  /** Found / total per phase, e.g. `{ 2: { found: 10, total: 10 } }`. */
  byPhase: Record<number, { found: number; total: number }>;
  totalIssues: number;
}

/** Score a run against the answer key (pure). */
export function scoreRun(result: Pick<RunResult, 'pages' | 'issues'>, key: AnswerKey): Score {
  const pageUrls = new Map(result.pages.map((p) => [p.id, p.url]));
  const bugs = key.bugs.map((bug) => {
    const hits = result.issues.filter((i) => matches(i, bug.match, pageUrls));
    return { bug, found: hits.length > 0, issues: hits };
  });

  const falsePositives: Issue[] = [];
  const noise: Score['noise'] = [];
  for (const issue of result.issues) {
    if (bugs.some((b) => b.issues.includes(issue))) continue;
    const known = key.expectedNoise.find((n) => matches(issue, n.match, pageUrls));
    if (known) noise.push({ issue, reason: known.reason });
    else falsePositives.push(issue);
  }

  const byPhase: Score['byPhase'] = {};
  for (const b of bugs) {
    const p = (byPhase[b.bug.phase] ??= { found: 0, total: 0 });
    p.total += 1;
    if (b.found) p.found += 1;
  }
  return { bugs, falsePositives, noise, byPhase, totalIssues: result.issues.length };
}

const PHASE_NAME: Record<number, string> = { 2: 'Page bugs', 3: 'Form bugs' };

/** The score as a plain-text table (no colours, so it can be pasted into PROGRESS.md). */
export function formatScore(score: Score, result: Pick<RunResult, 'pages'>): string {
  const pageUrls = new Map(result.pages.map((p) => [p.id, p.url]));
  const where = (i: Issue): string => {
    const paths = i.pageIds.flatMap((id) => safePath(pageUrls.get(id)));
    const shown = paths.slice(0, 3).join(', ');
    return paths.length > 3 ? `${shown} +${paths.length - 3}` : shown;
  };
  const describe = (i: Issue): string => `${i.type} · ${i.title} · ${where(i)}`;

  const idW = Math.max(2, ...score.bugs.map((b) => b.bug.id.length));
  const slugW = Math.max(4, ...score.bugs.map((b) => b.bug.slug.length));
  const lines = [
    `${'ID'.padEnd(idW)}  ${'Slug'.padEnd(slugW)}  Phase  Result  Matched by`,
    ...score.bugs.map((b) => {
      const first = b.issues[0];
      const by = first
        ? describe(first) + (b.issues.length > 1 ? ` (+${b.issues.length - 1})` : '')
        : '—';
      return `${b.bug.id.padEnd(idW)}  ${b.bug.slug.padEnd(slugW)}  ${String(b.bug.phase).padEnd(5)}  ${(b.found ? 'FOUND' : 'missed').padEnd(6)}  ${by}`;
    }),
    '',
  ];
  for (const phase of Object.keys(score.byPhase).map(Number).sort()) {
    const p = score.byPhase[phase];
    if (!p) continue;
    lines.push(`${PHASE_NAME[phase] ?? 'Bugs'} (phase ${phase}): ${p.found}/${p.total}`);
  }
  lines.push(`False positives: ${score.falsePositives.length}`);
  for (const i of score.falsePositives) lines.push(`  - ${i.severity} ${describe(i)}`);
  lines.push(`Expected noise ignored: ${score.noise.length}`);
  for (const n of score.noise) lines.push(`  - ${describe(n.issue)} — ${n.reason}`);
  lines.push(`Issues in results.json: ${score.totalIssues}`);
  return `${lines.join('\n')}\n`;
}

/** CLI entry: read both files, print the table. Returns the exit code. */
export function main(
  argv: string[],
  out: (s: string) => void = (s) => void process.stdout.write(s),
  err: (s: string) => void = (s) => void process.stderr.write(s),
): number {
  const [resultsPath = 'report/results.json', keyPath = 'bug-zoo/bugs.json'] = argv;
  let result: RunResult;
  let key: AnswerKey;
  try {
    result = JSON.parse(readFileSync(resultsPath, 'utf8')) as RunResult;
    key = parseAnswerKey(JSON.parse(readFileSync(keyPath, 'utf8')));
  } catch (e) {
    err(`score: ${(e as Error).message}\n`);
    return 2;
  }
  out(`Score: ${resultsPath} vs ${keyPath}\n\n`);
  out(formatScore(scoreRun(result, key), result));
  return 0;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) process.exitCode = main(process.argv.slice(2));
