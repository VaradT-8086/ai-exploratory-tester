// Task 2.12: the whole CLI as a child process against bug-zoo: exit code by failOn, the summary
// line, the report files, and Ctrl-C (SIGINT) writing partial results with exit 130.
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RunResult } from '../../src/core/types.js';
import { startZoo, type Zoo } from '../helpers/zoo.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const CLI = path.join(ROOT, 'src/cli.ts');

let zoo: Zoo;
beforeAll(async () => {
  zoo = await startZoo({ BUGS: 'all', ZOO_SEARCH_DELAY_MS: '800' });
});
afterAll(async () => {
  await zoo?.stop();
});

interface Exit {
  code: number | null;
  out: string;
  err: string;
  /** ms from SIGINT to exit, when a signal was sent. */
  afterSignalMs?: number;
}

/** Run the CLI; with `interruptAfter`, send SIGINT once that many pages were logged. */
function explorer(args: string[], interruptAfter?: number): Promise<Exit> {
  const child = spawn(process.execPath, ['--import', 'tsx', CLI, zoo.url, ...args], {
    cwd: ROOT,
    env: { ...process.env, NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  let signalledAt: number | undefined;
  child.stdout.on('data', (c: Buffer) => (out += c.toString()));
  child.stderr.on('data', (c: Buffer) => {
    err += c.toString();
    if (interruptAfter && signalledAt === undefined && err.includes(`[${interruptAfter}/`)) {
      signalledAt = performance.now();
      child.kill('SIGINT');
    }
  });
  return new Promise((resolve) => {
    child.once('exit', (code) =>
      resolve({
        code,
        out,
        err,
        ...(signalledAt !== undefined && { afterSignalMs: performance.now() - signalledAt }),
      }),
    );
  });
}

const readResults = async (dir: string) =>
  JSON.parse(await readFile(path.join(dir, 'results.json'), 'utf8')) as RunResult;

describe('explorer CLI on bug-zoo', () => {
  it('writes results.json and index.html, prints the summary and exits 1 by failOn', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'run-zoo-'));
    const r = await explorer([
      '--no-forms',
      '--max-pages',
      '6',
      '--fail-on',
      'major',
      '--out',
      dir,
    ]);
    expect(r.err).toMatch(/fail-on major: \d+ issues? at or above → exit 1/);
    expect(r.code).toBe(1);
    const results = await readResults(dir);
    expect(results.pages).toHaveLength(6);
    const last = r.out.trimEnd().split('\n').at(-1);
    expect(last).toMatch(
      new RegExp(`^6 pages · ${results.issues.length} issues? \\(.+\\) · .+index\\.html$`),
    );
    const html = await readFile(path.join(dir, 'index.html'), 'utf8');
    expect(html).toContain('<script type="application/json" id="data">');
  }, 120_000);

  it('on SIGINT finishes the current page, writes partial results and exits 130', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'run-zoo-'));
    const r = await explorer(['--no-forms', '--out', dir], 3);
    expect(r.err).toContain('Ctrl-C again to quit now');
    expect(r.code).toBe(130);
    // The browser was closed and the process ended instead of hanging.
    expect(r.afterSignalMs).toBeLessThan(30_000);
    const results = await readResults(dir);
    expect(results.stopReason).toBe('interrupted');
    expect(results.pages.length).toBeGreaterThanOrEqual(3);
    expect(results.pages.length).toBeLessThan(10);
    await access(path.join(dir, 'index.html'));
    expect(r.out.trimEnd().split('\n').at(-1)).toMatch(/^\d+ pages · /);
  }, 120_000);
});
