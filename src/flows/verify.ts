import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

/** One test's result in a Playwright run. */
export interface SpecTestResult {
  name: string;
  ok: boolean;
  error?: string;
}

/** What one run of a spec gave: per-test results, or why the run itself failed. */
export interface SpecRun {
  tests: SpecTestResult[];
  /** The run produced no usable report (config error, timeout, syntax error…). */
  error?: string;
}

export interface VerifyOptions {
  /** The app under test. */
  baseURL: string;
  /** Working directory: the repo with `generated-tests/playwright.config.ts`. */
  cwd: string;
  /** Absolute storage-state file for the tests (cookies such as dismissed banners). */
  storageState?: string;
  /** Env vars that must never reach the test process (API keys). */
  dropEnv?: readonly string[];
  timeoutMs?: number;
}

export const VERIFY_TIMEOUT_MS = 120_000;
const CONFIG = path.join('generated-tests', 'playwright.config.ts');
// Spec files are written under generated-tests/ so `@playwright/test` resolves from the repo.
const TEMP_PREFIX = path.join('generated-tests', '.verify-');

// eslint-disable-next-line no-control-regex -- strips terminal colour codes from errors
const ANSI = /\u001b\[[0-9;]*m/g;
const oneLine = (s: string, n = 300) => {
  const t = s.replace(ANSI, '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

interface JsonSpec {
  title: string;
  ok: boolean;
  tests?: { results?: { status?: string; error?: { message?: string } }[] }[];
}
interface JsonSuite {
  specs?: JsonSpec[];
  suites?: JsonSuite[];
}
interface JsonReport {
  suites?: JsonSuite[];
  errors?: { message?: string }[];
}

/** Per-test results from Playwright's JSON report. */
export function parseReport(stdout: string): SpecRun {
  const start = stdout.indexOf('{');
  let report: JsonReport;
  try {
    report = JSON.parse(start >= 0 ? stdout.slice(start) : stdout) as JsonReport;
  } catch {
    return { tests: [], error: `no JSON report: ${oneLine(stdout) || 'empty output'}` };
  }
  const tests: SpecTestResult[] = [];
  const walk = (s: JsonSuite) => {
    for (const spec of s.specs ?? []) {
      const results = spec.tests?.flatMap((t) => t.results ?? []) ?? [];
      const message = results.find((r) => r.error?.message)?.error?.message;
      tests.push({
        name: spec.title,
        ok: spec.ok,
        ...(!spec.ok && { error: oneLine(message ?? results.at(-1)?.status ?? 'failed') }),
      });
    }
    for (const child of s.suites ?? []) walk(child);
  };
  for (const s of report.suites ?? []) walk(s);
  const errors = (report.errors ?? []).map((e) => oneLine(e.message ?? '')).filter(Boolean);
  return { tests, ...(errors.length > 0 && { error: errors.join('; ') }) };
}

function playwrightCli(cwd: string): string {
  const require = createRequire(path.join(cwd, 'package.json'));
  return path.join(path.dirname(require.resolve('@playwright/test/package.json')), 'cli.js');
}

/** Kill a child started with `detached: true` and everything in its process group. */
function killGroup(child: ChildProcess): void {
  try {
    if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL'); // the group is already gone, or no process groups (Windows)
  }
}

/**
 * Runs a spec once with the generated-tests config and the JSON reporter, from a fresh temporary
 * folder under `generated-tests/` that is removed afterwards. No other file is touched.
 */
export async function runSpec(code: string, name: string, opts: VerifyOptions): Promise<SpecRun> {
  const dir = await mkdtemp(path.join(opts.cwd, TEMP_PREFIX));
  try {
    const file = path.join(dir, `${name}.spec.ts`);
    await writeFile(file, code, 'utf8');
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const k of opts.dropEnv ?? []) delete env[k];
    Object.assign(env, {
      EXPLORER_BASE_URL: opts.baseURL,
      EXPLORER_TEST_DIR: dir,
      EXPLORER_OUTPUT_DIR: path.join(dir, 'results'),
      FORCE_COLOR: '0',
    });
    if (opts.storageState) env.EXPLORER_STORAGE_STATE = opts.storageState;
    else delete env.EXPLORER_STORAGE_STATE;
    const args = [
      playwrightCli(opts.cwd),
      'test',
      file,
      '--config',
      path.join(opts.cwd, CONFIG),
      '--reporter=json',
    ];
    const out = await new Promise<{ stdout: string; stderr: string; timedOut: boolean }>(
      (resolve) => {
        // Its own process group, so a timeout kills Playwright's workers too: killing only the
        // runner left a worker that wrote into the temp folder after it had been removed.
        const child = spawn(process.execPath, args, { cwd: opts.cwd, env, detached: true });
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
        child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
        const timer = setTimeout(() => {
          timedOut = true;
          killGroup(child);
        }, opts.timeoutMs ?? VERIFY_TIMEOUT_MS);
        // A detached group gets no Ctrl-C from the terminal: take it down if explorer exits first.
        const onExit = () => killGroup(child);
        process.once('exit', onExit);
        const done = () => {
          clearTimeout(timer);
          process.off('exit', onExit);
        };
        child.on('close', () => {
          done();
          resolve({ stdout, stderr, timedOut });
        });
        child.on('error', (err) => {
          done();
          resolve({ stdout, stderr: err.message, timedOut });
        });
      },
    );
    if (out.timedOut)
      return { tests: [], error: `timed out after ${opts.timeoutMs ?? VERIFY_TIMEOUT_MS} ms` };
    const run = parseReport(out.stdout);
    if (run.tests.length === 0 && !run.error) {
      return { tests: [], error: oneLine(out.stderr) || 'no tests ran' };
    }
    return run;
  } finally {
    // Only the folder mkdtemp just created, never anything else.
    if (path.basename(dir).startsWith('.verify-')) await rm(dir, { recursive: true, force: true });
  }
}

/** Writes a verified spec as `<outDir>/<name>.spec.ts` (creating outDir) and returns its path. */
export async function writeSpec(code: string, name: string, outDir: string): Promise<string> {
  await mkdir(outDir, { recursive: true });
  const file = path.join(outDir, `${name}.spec.ts`);
  await writeFile(file, code, 'utf8');
  return file;
}
