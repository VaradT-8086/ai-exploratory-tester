import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import type { Flow } from '../../../src/core/types.js';

// tests/regression/bug-zoo/flows.json drives the regression proof in CI: it must describe exactly
// the promoted specs, so a hand edit to one without the other fails here, not silently in CI.
const ROOT = path.resolve(import.meta.dirname, '../../..');
const manifest = JSON.parse(
  readFileSync(path.join(ROOT, 'tests/regression/bug-zoo/flows.json'), 'utf8'),
) as { flows: Flow[] };

/** The titles of the top-level `test('…', …)` calls, in file order. */
function testTitles(file: string): string[] {
  const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
  const titles: string[] = [];
  for (const st of src.statements) {
    if (!ts.isExpressionStatement(st) || !ts.isCallExpression(st.expression)) continue;
    const call = st.expression;
    const arg = call.arguments[0];
    if (ts.isIdentifier(call.expression) && call.expression.text === 'test' && arg)
      if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) titles.push(arg.text);
  }
  return titles;
}

describe('promoted bug-zoo specs and their manifest', () => {
  it('lists the 4 verified flows, each pointing at a promoted spec', () => {
    expect(manifest.flows.map((f) => [f.kind, f.verified, f.testFile])).toEqual([
      ['signup', true, 'tests/regression/bug-zoo/signup.spec.ts'],
      ['checkout', true, 'tests/regression/bug-zoo/checkout.spec.ts'],
      ['login', true, 'tests/regression/bug-zoo/login.spec.ts'],
      ['search', true, 'tests/regression/bug-zoo/search.spec.ts'],
    ]);
  });

  it.each(manifest.flows.map((f) => [f.kind, f] as const))(
    '%s: the spec has exactly the kept tests, in order',
    (_kind, flow) => {
      const file = path.join(ROOT, flow.testFile ?? '');
      expect(existsSync(file)).toBe(true);
      const kept = (flow.tests ?? []).filter((t) => t.ok).map((t) => t.name);
      expect(testTitles(file)).toEqual(kept);
    },
  );

  it('adds up to 37 tests', () => {
    expect(manifest.flows.reduce((n, f) => n + (f.tests ?? []).filter((t) => t.ok).length, 0)).toBe(
      37,
    );
  });
});
