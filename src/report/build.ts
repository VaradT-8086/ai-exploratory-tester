import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { ConfigError } from '../core/errors.js';
import type { RunResult } from '../core/types.js';
import { renderReport } from './template.js';

const Page = z.looseObject({
  id: z.string(),
  url: z.string(),
  title: z.string(),
  depth: z.number(),
  parentId: z.string().optional(),
  reachedBy: z.looseObject({ kind: z.string(), label: z.string() }),
  status: z.number(),
  issueIds: z.array(z.string()),
});

const Issue = z.looseObject({
  id: z.string(),
  type: z.string(),
  severity: z.enum(['critical', 'major', 'minor']),
  title: z.string(),
  message: z.string(),
  evidence: z.record(z.string(), z.unknown()),
  occurrences: z.number(),
  pageIds: z.array(z.string()),
  screenshot: z.string().optional(),
  trace: z.string().optional(),
});

const Results = z.looseObject({
  version: z.literal(1),
  startedAt: z.string(),
  finishedAt: z.string(),
  baseURL: z.string(),
  configSummary: z.record(z.string(), z.unknown()),
  pages: z.array(Page),
  issues: z.array(Issue),
  forms: z.array(z.unknown()),
  flows: z.array(z.unknown()),
  llm: z.looseObject({ calls: z.number(), cacheHits: z.number(), estCostUsd: z.number() }),
  stopReason: z.string(),
  blocked: z.array(z.looseObject({ url: z.string() })).optional(),
});

/**
 * Check that parsed JSON has the shape the report reads (version 1). Forms and flows are only
 * checked to be arrays until Phase 3 renders them. Throws ConfigError naming the first problem.
 */
export function parseResults(json: unknown, source = 'results.json'): RunResult {
  const r = Results.safeParse(json);
  if (!r.success) {
    const issue = r.error.issues[0];
    const where = issue?.path.length ? issue.path.join('.') : '(root)';
    throw new ConfigError(`${source}: ${where}: ${issue?.message ?? 'invalid'}`);
  }
  // The schema checks every field the report reads; the rest is passed through untouched.
  return r.data as unknown as RunResult;
}

/**
 * The report folder as the trace command should name it: relative to `cwd` with forward
 * slashes, `''` for cwd itself, or undefined when it is outside cwd (never an absolute path).
 */
export function traceDirFor(outDir: string, cwd: string): string | undefined {
  const rel = path.relative(cwd, path.resolve(cwd, outDir));
  if (rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  return rel.split(path.sep).join('/');
}

/** Options for `buildReport`. */
export interface BuildOptions {
  /** Working directory for the trace command's path; defaults to `process.cwd()`. */
  cwd?: string;
}

/** Read `results.json` (only) and write the self-contained `index.html` into `outDir` (REP-1/2). */
export async function buildReport(
  resultsPath: string,
  outDir: string,
  opts: BuildOptions = {},
): Promise<string> {
  let raw: string;
  try {
    raw = await readFile(resultsPath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'read error';
    throw new ConfigError(`Cannot read ${resultsPath} (${code}).`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new ConfigError(`${resultsPath} is not valid JSON.`);
  }
  const result = parseResults(json, path.basename(resultsPath));
  // Next to this module in both src/ (tsx) and dist/ (copied by the build script).
  const client = await readFile(new URL('./client.js', import.meta.url), 'utf8');
  const html = renderReport(result, {
    client,
    traceDir: traceDirFor(outDir, opts.cwd ?? process.cwd()),
  });
  await mkdir(outDir, { recursive: true });
  const file = path.join(outDir, 'index.html');
  await writeFile(file, html, 'utf8');
  return file;
}
