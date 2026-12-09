// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const FEATURES = ['crawler', 'checks', 'store', 'report', 'llm', 'agent', 'flows'];

/**
 * WORKFLOW.md section 8 dependency rules: core imports nothing from the project; crawler, checks,
 * store, report and llm import only core plus config *types*; nothing but cli imports run.ts.
 * (agent → llm and flows → agent are allowed and land in Phase 3.)
 */
function moduleBoundaries() {
  const message = 'Module boundary (WORKFLOW.md section 8).';
  const rule = (files, group, configTypesOnly) => ({
    files,
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            { group, message },
            ...(configTypesOnly
              ? [
                  {
                    group: ['../config/*'],
                    allowTypeImports: true,
                    message: `${message} Config types only.`,
                  },
                ]
              : []),
          ],
        },
      ],
    },
  });
  const others = (self) => FEATURES.filter((f) => f !== self).map((f) => `../${f}/*`);
  return [
    rule(['src/core/**/*.ts'], ['../*'], false),
    ...['crawler', 'checks', 'store', 'report', 'llm'].map((m) =>
      rule([`src/${m}/**/*.ts`], [...others(m), '../run.js', '../cli.js'], true),
    ),
    // agent may also use llm (section 8).
    rule(
      ['src/agent/**/*.ts'],
      [...others('agent').filter((g) => g !== '../llm/*'), '../run.js', '../cli.js'],
      true,
    ),
    // flows may also use agent's pure helpers (the replay template and value substitution).
    rule(
      ['src/flows/**/*.ts'],
      [...others('flows').filter((g) => g !== '../agent/*'), '../run.js', '../cli.js'],
      true,
    ),
  ];
}

export default tseslint.config(
  {
    ignores: [
      'dist/',
      'report/',
      'node_modules/',
      'coverage/',
      'test-results/',
      'playwright-report/',
      '.explorer-cache/',
      'generated-tests/pending/',
      'generated-tests/.verify-*/',
      'bug-zoo/',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.check.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  ...moduleBoundaries(),
  {
    // Plain JS config files aren't part of the TS project.
    files: ['**/*.{js,mjs,cjs}'],
    ...tseslint.configs.disableTypeChecked,
  },
);
