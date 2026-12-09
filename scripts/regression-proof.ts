// Regression proof (Task 3.14): every verified bug-zoo spec passes on the clean app (twice in a
// row) and with an unrelated bug on, and fails with its flow's bug on, where the failures must
// include the test related to that bug. No LLM calls.
//   npx tsx scripts/regression-proof.ts <results.json of the clean run, or tests/regression/bug-zoo/flows.json>
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Flow, FlowKind, FlowTest, RunResult } from '../src/core/types.js';
import { runSpec, type SpecRun } from '../src/flows/verify.js';
import { startZoo } from '../test/helpers/zoo.js';

/** The bugs each flow's spec must catch (WORKFLOW 3.14). */
export const RELATED: Partial<Record<FlowKind, string[]>> = {
  signup: ['B11', 'B12'],
  checkout: ['B14'],
};
/** A bug no generated flow touches: the control row. */
export const CONTROL_BUG = 'B01';

const entries = (t: FlowTest) => Object.entries(t.values ?? {});
const isPasswordKey = (k: string) => /password|passwort/i.test(k);

/**
 * Whether a test exercises a bug, judged from its input values (never from its name):
 * B11 = a password left empty while every non-password field is filled; B12 = a name over 255
 * characters; B14 = a quantity of 0 or less.
 */
export function isRelated(bug: string, t: FlowTest): boolean {
  const v = entries(t);
  switch (bug) {
    case 'B11':
      return (
        v.some(([k, x]) => isPasswordKey(k) && x === '') &&
        v.filter(([k]) => !isPasswordKey(k)).every(([, x]) => x.trim() !== '')
      );
    case 'B12':
      return v.some(([k, x]) => /name/i.test(k) && [...x].length > 255);
    case 'B14':
      return v.some(([k, x]) => /\b(qty|quantity)\b/i.test(k) && x.trim() !== '' && Number(x) <= 0);
    default:
      return false;
  }
}

export type RowKind = 'clean' | 'clean (2nd run)' | 'control' | 'bug';

export interface Row {
  flow: FlowKind;
  kind: RowKind;
  bugs: string;
  failed: string[];
  related: string[];
  ok: boolean;
  why: string;
}

/** Judge one run: clean and control rows must be all green; a bug row must fail a related test. */
export function judgeRow(flow: Flow, kind: RowKind, bugs: string, run: SpecRun): Row {
  const failed = run.tests.filter((t) => !t.ok).map((t) => t.name);
  const tests = (flow.tests ?? []).filter((t) => t.ok);
  const base = { flow: flow.kind, kind, bugs, failed };
  if (run.error && run.tests.length === 0) {
    return { ...base, related: [], ok: false, why: `the spec did not run: ${run.error}` };
  }
  if (run.tests.length !== tests.length) {
    return {
      ...base,
      related: [],
      ok: false,
      why: `${run.tests.length} tests ran, the spec has ${tests.length}`,
    };
  }
  if (kind !== 'bug') {
    return {
      ...base,
      related: [],
      ok: failed.length === 0,
      why: failed.length === 0 ? 'all passed' : `${failed.length} failed`,
    };
  }
  const related = tests.filter((t) => isRelated(bugs, t)).map((t) => t.name);
  if (related.length === 0) return { ...base, related, ok: false, why: 'no related test' };
  const caught = failed.filter((n) => related.includes(n));
  if (caught.length > 0)
    return { ...base, related, ok: true, why: `caught by ${caught.length} related` };
  return {
    ...base,
    related,
    ok: false,
    why: failed.length ? 'only unrelated tests failed' : 'nothing failed',
  };
}

const cell = (s: string) => s.replace(/\|/g, '\\|');

/** The table, with the failing tests (related ones marked ★) under each row. */
export function formatRows(rows: readonly Row[]): string {
  const lines = [
    '| Spec | Run | BUGS | Result | Failed tests | Verdict |',
    '|---|---|---|---|---|---|',
  ];
  for (const r of rows) {
    lines.push(
      `| ${r.flow} | ${r.kind} | ${r.bugs} | ${r.failed.length ? `${r.failed.length} failed` : 'all passed'} | ` +
        `${cell(r.failed.map((n) => (r.related.includes(n) ? `★ ${n}` : n)).join('<br>') || '—')} | ` +
        `${r.ok ? 'OK' : 'WRONG'}: ${cell(r.why)} |`,
    );
  }
  const wrong = rows.filter((r) => !r.ok).length;
  lines.push('', `${rows.length} rows, ${wrong} wrong. ★ = a test related to the row's bug.`);
  return `${lines.join('\n')}\n`;
}

async function proveFlow(flow: Flow, root: string, log: (s: string) => void): Promise<Row[]> {
  const code = readFileSync(path.join(root, flow.testFile ?? ''), 'utf8');
  const rows: Row[] = [];
  const withZoo = async (bugs: string, runs: number) => {
    const zoo = await startZoo({ BUGS: bugs });
    try {
      const out: SpecRun[] = [];
      for (let i = 0; i < runs; i++) {
        out.push(await runSpec(code, flow.kind, { baseURL: zoo.url, cwd: root }));
      }
      return out;
    } finally {
      await zoo.stop();
    }
  };
  log(`${flow.kind}: BUGS=none ×2`);
  const [c1, c2] = await withZoo('none', 2);
  rows.push(judgeRow(flow, 'clean', 'none', c1!), judgeRow(flow, 'clean (2nd run)', 'none', c2!));
  log(`${flow.kind}: BUGS=${CONTROL_BUG}`);
  rows.push(judgeRow(flow, 'control', CONTROL_BUG, (await withZoo(CONTROL_BUG, 1))[0]!));
  for (const bug of RELATED[flow.kind] ?? []) {
    log(`${flow.kind}: BUGS=${bug}`);
    rows.push(judgeRow(flow, 'bug', bug, (await withZoo(bug, 1))[0]!));
  }
  return rows;
}

/** CLI entry. Exit 0 when every row is right, 1 when any row is wrong, 2 for bad input. */
export async function main(
  argv: string[],
  out: (s: string) => void = (s) => void process.stdout.write(s),
  err: (s: string) => void = (s) => void process.stderr.write(s),
): Promise<number> {
  const root = path.resolve(import.meta.dirname, '..');
  const [resultsPath] = argv;
  if (!resultsPath) {
    err('usage: regression-proof <results.json of the clean generation run>\n');
    return 2;
  }
  let result: RunResult;
  try {
    result = JSON.parse(readFileSync(resultsPath, 'utf8')) as RunResult;
  } catch (e) {
    err(`regression-proof: ${(e as Error).message}\n`);
    return 2;
  }
  const flows = result.flows.filter(
    (f) => f.verified && f.testFile && existsSync(path.join(root, f.testFile)),
  );
  if (flows.length === 0) {
    err('regression-proof: no verified spec on disk in that run\n');
    return 2;
  }
  const rows: Row[] = [];
  for (const flow of flows) rows.push(...(await proveFlow(flow, root, (s) => err(`${s}\n`))));
  out(formatRows(rows));
  return rows.every((r) => r.ok) ? 0 : 1;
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

if (isEntryPoint()) process.exitCode = await main(process.argv.slice(2));
