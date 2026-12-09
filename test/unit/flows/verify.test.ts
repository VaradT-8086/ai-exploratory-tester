import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { FormRecord, PageRecord } from '../../../src/core/types.js';
import { generateFlows, verifyFlow, type FlowConfig } from '../../../src/flows/index.js';
import { labelFlows } from '../../../src/flows/label.js';
import { parseReport, type SpecRun } from '../../../src/flows/verify.js';

const fixture = JSON.parse(
  readFileSync(new URL('../../fixtures/flows/m4-run.json', import.meta.url), 'utf8'),
) as { forms: FormRecord[]; pages: PageRecord[] };
const signupFlow = () => labelFlows(fixture.forms, fixture.pages).find((f) => f.kind === 'signup')!;
const CFG: FlowConfig = {
  baseURL: 'http://localhost:3000',
  cwd: '/repo',
  outDir: '/repo/generated-tests/pending/bug-zoo',
  flows: ['signup', 'login', 'search', 'add-to-cart', 'checkout'],
  date: '2026-12-09',
};
const titles = (code: string) =>
  [...code.matchAll(/^test\('((?:[^'\\]|\\.)*)'/gm)].map((m) => m[1]!);

/** A fake Playwright: fails the tests whose title matches `fail`, records each run's code. */
function fakeDeps(fail: (title: string, run: number) => boolean) {
  const runs: string[] = [];
  const written: { name: string; outDir: string; code: string }[] = [];
  return {
    runs,
    written,
    deps: {
      run: (code: string): Promise<SpecRun> => {
        runs.push(code);
        const n = runs.length;
        return Promise.resolve({
          tests: titles(code).map((t) => {
            const name = t.replace(/\\'/g, "'");
            return fail(name, n)
              ? { name, ok: false, error: 'Timed out 5000ms' }
              : { name, ok: true };
          }),
        });
      },
      write: (code: string, name: string, outDir: string) => {
        written.push({ name, outDir, code });
        return Promise.resolve(`${outDir}/${name}.spec.ts`);
      },
    },
  };
}

describe('parseReport', () => {
  it('reads nested suites, failure messages (colour codes stripped) and top-level errors', () => {
    const report = {
      suites: [
        {
          specs: [],
          suites: [
            {
              specs: [
                { title: 'a', ok: true, tests: [{ results: [{ status: 'passed' }] }] },
                {
                  title: 'b',
                  ok: false,
                  tests: [
                    {
                      results: [
                        {
                          status: 'failed',
                          error: { message: '\u001b[31mExpected\u001b[39m "x"\n  got "y"' },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
      errors: [],
    };
    expect(parseReport(`noise\n${JSON.stringify(report)}`)).toEqual({
      tests: [
        { name: 'a', ok: true },
        { name: 'b', ok: false, error: 'Expected "x" got "y"' },
      ],
    });
    expect(
      parseReport(JSON.stringify({ suites: [], errors: [{ message: 'SyntaxError: x' }] })),
    ).toEqual({
      tests: [],
      error: 'SyntaxError: x',
    });
    expect(parseReport('').error).toMatch(/^no JSON report/);
  });
});

describe('verifyFlow', () => {
  it('all green on the first run: written once, every test kept', async () => {
    const f = fakeDeps(() => false);
    const flow = await verifyFlow(signupFlow(), fixture.forms, CFG, f.deps);
    expect(f.runs).toHaveLength(1);
    expect(f.written).toEqual([expect.objectContaining({ name: 'signup', outDir: CFG.outDir })]);
    expect(flow).toMatchObject({
      verified: true,
      testFile: 'generated-tests/pending/bug-zoo/signup.spec.ts',
    });
    expect(flow.tests).toHaveLength(10);
    expect(flow.tests?.every((t) => t.ok)).toBe(true);
    expect(flow.tests?.filter((t) => t.derived).map((t) => t.set)).toEqual([
      'only Name empty (derived)',
      'only Email empty (derived)',
      'only Password + Confirm password empty (derived)',
      'only Confirm password empty (derived)',
    ]);
    expect(flow.notes).toEqual(['"very long name" on /signup: judged unexpected (crash)']);
    expect(flow.code).toBeUndefined();
  });

  it('drops failing tests by name with their error, re-runs the pruned spec, then writes it', async () => {
    const f = fakeDeps((t) => t.startsWith('signup: unicode and emoji'));
    const flow = await verifyFlow(signupFlow(), fixture.forms, CFG, f.deps);
    expect(f.runs).toHaveLength(2);
    expect(f.runs[1]).not.toContain('unicode and emoji');
    expect(f.written[0]?.code).toBe(f.runs[1]);
    expect(flow.verified).toBe(true);
    expect(flow.tests?.filter((t) => !t.ok)).toEqual([
      expect.objectContaining({
        name: expect.stringMatching(/^signup: unicode and emoji/) as unknown,
        ok: false,
        error: 'Timed out 5000ms',
        set: 'unicode and emoji',
      }),
    ]);
    expect(flow.tests).toHaveLength(10);
  });

  it('a failing happy path: not verified, not written, code kept for the report', async () => {
    const f = fakeDeps((t) => t.startsWith('signup: realistic'));
    const flow = await verifyFlow(signupFlow(), fixture.forms, CFG, f.deps);
    expect(f.written).toEqual([]);
    expect(flow).toMatchObject({ verified: false });
    expect(flow.failReason).toMatch(/^the happy path failed: Timed out/);
    expect(flow.code).toContain("test('signup: realistic");
  });

  it('a pruned spec that fails again is not written', async () => {
    const f = fakeDeps((t, run) =>
      run === 1 ? t.includes('invalid email') : t.includes('whitespace'),
    );
    const flow = await verifyFlow(signupFlow(), fixture.forms, CFG, f.deps);
    expect(f.written).toEqual([]);
    expect(flow.verified).toBe(false);
    expect(flow.failReason).toMatch(
      /^the pruned spec failed on its second run: signup: whitespace only/,
    );
    expect(flow.tests?.filter((t) => !t.ok).map((t) => t.set)).toEqual([
      'whitespace only',
      'invalid email',
    ]);
  });

  it('a spec that does not run at all records the error on every test', async () => {
    const flow = await verifyFlow(signupFlow(), fixture.forms, CFG, {
      run: () => Promise.resolve({ tests: [], error: 'SyntaxError' }),
      write: () => Promise.reject(new Error('must not write')),
    });
    expect(flow.failReason).toBe('the spec did not run: SyntaxError');
    expect(flow.tests?.every((t) => !t.ok && t.error === 'SyntaxError')).toBe(true);
  });
});

describe('generateFlows', () => {
  it('records every labelled flow (skipped ones with their reason) and logs drops', async () => {
    const flows: unknown[] = [];
    const lines: string[] = [];
    const f = fakeDeps((t) => t.startsWith('login: empty fields'));
    const out = await generateFlows(
      { forms: fixture.forms, pages: fixture.pages, addFlow: (x) => flows.push(x) },
      CFG,
      { info: (m) => lines.push(m), warn: (m) => lines.push(`WARN ${m}`) },
      f.deps,
    );
    expect(out.map((x) => [x.kind, x.verified])).toEqual([
      ['signup', true],
      ['checkout', true],
      ['login', true],
      ['search', true],
    ]);
    expect(flows).toHaveLength(4);
    expect(lines.some((l) => l.startsWith('WARN tests: dropped "login: empty fields'))).toBe(true);
    expect(lines).toContain(
      'tests: signup → generated-tests/pending/bug-zoo/signup.spec.ts (10 passed)',
    );
  });
});
