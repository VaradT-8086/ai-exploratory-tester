import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FormRecord, PageRecord } from '../../src/core/types.js';
import { buildCases, renderSpec } from '../../src/flows/codegen.js';
import { verifyFlow } from '../../src/flows/index.js';
import { labelFlows } from '../../src/flows/label.js';
import { runSpec } from '../../src/flows/verify.js';
import { startZoo } from '../helpers/zoo.js';

// Real Playwright test runs (no LLM) of specs generated from the M4 run's recorded signup form.
const ROOT = path.resolve(import.meta.dirname, '../..');
const fixture = JSON.parse(
  readFileSync(path.join(ROOT, 'test/fixtures/flows/m4-run.json'), 'utf8'),
) as { forms: FormRecord[]; pages: PageRecord[] };
const signup = labelFlows(fixture.forms, fixture.pages).find((f) => f.kind === 'signup')!;
const built = buildCases(signup, fixture.forms);
if ('skip' in built) throw new Error(built.skip);
const code = renderSpec(signup, fixture.forms, built.cases, { date: '2026-12-09' });
const ENV = { ZOO_SEARCH_DELAY_MS: '800' };

describe('generated signup spec on bug-zoo (real Playwright)', () => {
  it('passes on BUGS=none; with B11 only the derived empty-password test fails', async () => {
    const clean = await startZoo({ ...ENV, BUGS: 'none' });
    let none;
    try {
      none = await runSpec(code, 'signup', { baseURL: clean.url, cwd: ROOT });
    } finally {
      await clean.stop();
    }
    expect(none.error).toBeUndefined();
    expect(none.tests).toHaveLength(built.cases.length);
    expect(none.tests.filter((t) => !t.ok)).toEqual([]);

    const b11 = await startZoo({ ...ENV, BUGS: 'B11' });
    let bug;
    try {
      bug = await runSpec(code, 'signup', { baseURL: b11.url, cwd: ROOT });
    } finally {
      await b11.stop();
    }
    expect(bug.tests.filter((t) => !t.ok).map((t) => t.name)).toEqual([
      'signup: only Password + Confirm password empty (derived) → shows "Please fix the highlighted fields."',
    ]);
    // The temporary spec folders are gone.
    expect(
      readdirSync(path.join(ROOT, 'generated-tests')).filter((n) => n.startsWith('.verify-')),
    ).toEqual([]);
  }, 120_000);

  it('verifyFlow writes the passing spec, drops a test that fails, and says so', async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), 'explorer-flows-'));
    const forms = structuredClone(fixture.forms);
    // Make one edge test wrong on purpose: its recorded outcome no longer matches the app.
    const form = forms.find((f) => f.url.endsWith('/signup'))!;
    const res = form.results.find((r) => r.set === 'invalid email')!;
    res.evidence.snapshotExcerpt = '- status: Account created for nobody.\n---\n- form';
    const zoo = await startZoo({ ...ENV, BUGS: 'none' });
    try {
      const flow = await verifyFlow(signup, forms, {
        baseURL: zoo.url,
        cwd: ROOT,
        outDir: out,
        flows: ['signup'],
        date: '2026-12-09',
      });
      expect(flow.verified).toBe(true);
      const file = path.join(out, 'signup.spec.ts');
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, 'utf8')).not.toContain('Account created for nobody');
      expect(flow.tests?.filter((t) => !t.ok)).toEqual([
        expect.objectContaining({
          name: 'signup: invalid email → shows "Account created for nobody."',
          ok: false,
          error: expect.stringContaining('toContainText') as unknown,
        }),
      ]);
      expect(flow.tests?.filter((t) => t.ok)).toHaveLength(built.cases.length - 1);
    } finally {
      await zoo.stop();
      await rm(out, { recursive: true, force: true });
    }
  }, 180_000);
});

// In this file (not its own) because every test here creates `.verify-*` folders: files run in
// parallel, so another file's folders would show up in these "nothing left behind" checks.
// A test that never ends: the runner is killed by runSpec's timeout while the worker is inside it.
const HANGING = `import { test } from '@playwright/test';
test('hangs', async ({ page }) => {
  await page.setContent('<p>waiting</p>');
  await new Promise(() => {});
});
`;

describe('runSpec timeout (real Playwright)', () => {
  it('kills the whole run and leaves no temp folder behind, even after the workers shut down', async () => {
    const verifyDirs = () =>
      readdirSync(path.join(ROOT, 'generated-tests')).filter((n) => n.startsWith('.verify-'));
    const run = await runSpec(HANGING, 'hang', {
      baseURL: 'http://127.0.0.1:9',
      cwd: ROOT,
      timeoutMs: 8_000,
    });
    expect(run.error).toBe('timed out after 8000 ms');
    // An orphaned worker used to write error-context.md into the removed folder a moment later.
    await new Promise((r) => setTimeout(r, 4_000));
    expect(verifyDirs()).toEqual([]);
  }, 30_000);
});
