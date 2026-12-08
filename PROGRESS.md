# PROGRESS

Current milestone: M0
Current task: 1.6
Last updated: 2026-12-08

## Task status
### Phase 1 — Foundation
- [x] 1.1 Repo scaffold
- [x] 1.2 Logger, hash, budget
- [x] 1.3 Core types + URL utilities
- [x] 1.4 Config
- [x] 1.5 CLI skeleton
- [ ] 1.6 bug-zoo (B01–B10)
- [ ] 1.7 CI lint + tests
- [ ] CHECKPOINT M0
### Phase 2 — Deterministic core
- [ ] 2.1 Queue
- [ ] 2.2 Element discovery
- [ ] 2.3 Interaction + SPA
- [ ] 2.4 Crawl loop
- [ ] 2.5 CLI wiring + integration test
- [ ] CHECKPOINT M1
- [ ] 2.6 Listeners
- [ ] 2.7 Checks
- [ ] 2.8 Evidence
- [ ] 2.9 Store, grouping, severity
- [ ] 2.10 Score script
- [ ] CHECKPOINT M2
- [ ] 2.11 HTML report
- [ ] 2.12 Orchestrator v1
- [ ] CHECKPOINT M3
### Phase 3 — AI layer
- [ ] 3.0 bug-zoo form bugs
- [ ] 3.1 LLM providers
- [ ] 3.2 Cache
- [ ] 3.3 Form detection
- [ ] 3.4 MCP client
- [ ] 3.5 Plan
- [ ] 3.6 Act
- [ ] 3.7 Replay
- [ ] 3.8 Evidence + judge
- [ ] 3.9 Orchestrator wiring
- [ ] 3.10 Provider gate
- [ ] CHECKPOINT M4
- [ ] 3.11 Flow labelling
- [ ] 3.12 Codegen
- [ ] 3.13 Verify + write
- [ ] 3.14 Regression proof (+ Juice Shop)
- [ ] CHECKPOINT M5
### Phase 4 — Ship
- [ ] 4.1 Explore workflow + Pages
- [ ] 4.2 Juice Shop workflow
- [ ] 4.3 README
- [ ] 4.4 Demo + final numbers
- [ ] CHECKPOINT M6

## Checkpoint results
<!-- paste score output, timings, costs per checkpoint -->
- 2026-12-08 — Task 1.1 verify: `npm run typecheck && npm run lint && npm test` → exit 0 (1 test file, 1 test passed). Chromium 159.0.8154.6 installed and launches headless.
- 2026-12-08 — Task 1.2 verify: lint + typecheck + `npm test` → exit 0, 24 tests in 4 files (hash 8, budget 7, logger 6, errors 3). Placeholder test removed.
- 2026-12-08 — Task 1.3 verify: `npm test` → exit 0, 82 tests in 5 files; `url.test.ts` has 58 (normalise 26, pathOf 2, inScope 17, patternOf 13).
- 2026-12-08 — Task 1.4 verify (this task has no Verify line of its own; used the section 2 gate): lint + typecheck + `npm test` → exit 0, 116 tests in 6 files (`config/load.test.ts` 34). The exit-2 path is checked in 1.5.
- 2026-12-08 — Task 1.5 verify: `npm run dev -- http://localhost:3000 --depth 2` → prints the resolved config with `maxDepth: 2`, exit 0 (warns that GEMINI_API_KEY is unset and continues with forms disabled). `npm run dev -- https://example.com` → "Refusing to explore example.com ...", exit 2. Lint + typecheck + `npm test` → 150 tests in 7 files (`cli.test.ts` 34). `npm run build` compiles, and `node dist/cli.js` runs (exit 2 on the gate, `--version` prints 0.1.0).

## Decisions & deviations
<!-- date — what changed — why -->
- 2026-12-08 — Task 1.1 — TypeScript pinned to 6.0.3, not the latest 7.0.2 — typescript-eslint 8.75 supports TypeScript only up to 6.0 (`>=4.8.4 <6.1.0`).
- 2026-12-08 — Task 1.1 — `@types/node` pinned to 22.20.7, not the latest 26.x — it should match the Node 22 runtime (.nvmrc).
- 2026-12-08 — Task 1.1 — Added dev dependency `@eslint/js` (not in section 3.3) — the ESLint flat config needs it for the base `recommended` rules.
- 2026-12-08 — Task 1.1 — Workspaces are `["bug-zoo"]`, not `[".", "bug-zoo"]` — the root package is always the workspace root, so listing "." isn't valid. `bug-zoo/package.json` is a stub (deps + start script) until Task 1.6.
- 2026-12-08 — Task 1.1 — `typecheck` is `tsc --noEmit -p tsconfig.check.json` — `tsconfig.json` has `rootDir: src` for the build, so plain `tsc --noEmit` would never type-check `test/` or `scripts/`. `tsconfig.check.json` extends it with `rootDir: "."`. ESLint uses the same file.
- 2026-12-08 — Task 1.1 — `lint` passes `--ignore-path .gitignore --ignore-path .prettierignore --ignore-path .git/info/exclude` to Prettier — Prettier doesn't read git's local exclude file by default, so locally excluded files were being checked. A missing ignore file is tolerated, so CI is fine.
- 2026-12-08 — Task 1.2 — `core/errors.ts` written in 1.2, not 1.3 — `BudgetExceeded` belongs with the budget and Task 1.4 needs `ConfigError`. `StopReason` is a local union in `budget.ts` until `types.ts` exists in 1.3.
- 2026-12-08 — Task 1.3 — `StopReason` is now `Exclude<RunResult['stopReason'], 'done'>`. `inScope(url, scope)` takes a `ScopeRules` object (`allowedDomains` plus the precompiled `includeRe`/`excludeRe`), so `ResolvedConfig.scope` can be passed straight in. Include/exclude regexes are tested against path + query (`pathOf`), so `?action=logout` is excluded too. Host matching is exact (no subdomains). `normalise` throws `TypeError` on unparseable input, and the crawler catches it.
- 2026-12-08 — Task 1.3 — Added `.vitest` to `.gitignore` — Vitest 5 writes `--reporter=json` output to `.vitest/json/` by default.
- 2026-12-08 — Task 1.4 — Config file loading (M-02 asks for the approach to be recorded): plain dynamic `import(pathToFileURL(file))`, with no tsx `register` API at runtime. A `.ts` config works under `tsx` (`npm run dev`, `explore:zoo`) and Vitest. In the built `dist`, `.js`/`.mjs` always work, and `.ts` works on Node ≥ 22.18 through built-in type stripping, as long as it imports from the package (not `./src/*.js`). `tsx` stays a dev dependency.
- 2026-12-08 — Task 1.4 — `scope.allowedDomains` defaults to `[]`, not `['localhost']` — M-02 says the URL's host is added only when the list is empty, so a `['localhost']` default would put `http://127.0.0.1:3100` out of scope. The example `explorer.config.ts` still sets `['localhost']` explicitly.
- 2026-12-08 — Task 1.4 — `llm.model` and `llm.smartJudgeModel` are optional in the schema. The loader fills them per provider (gemini: `gemini-3.1-flash-lite` / `gemini-3.5-flash`; openai: `gpt-6.1-terra` for both), so `--provider openai` alone doesn't send a Gemini model ID to OpenAI. When `--provider` differs from the file's provider and `--model` isn't given, the file's model IDs are dropped. The OpenAI smart-judge default isn't in WORKFLOW; I used the OpenAI default model.
- 2026-12-08 — Task 1.4 — Config sections are strict objects, so unknown keys (typos such as `maxDepht`) are rejected with `scope: Unrecognized key: "maxDepht"`. zod 4 phrases type errors as `Invalid input: expected number, received string` (WORKFLOW's example used the zod 3 wording).
- 2026-12-08 — Task 1.4 — `ResolvedConfig` derived fields: `scope.includeRe`/`excludeRe` (so `inScope(url, cfg.scope)` works directly), `safety.denyRe` (case-insensitive), absolute `report.outDir`, `apiKeyPresent`, `configPath`, plus runtime flags `llm.smart` (`--smart`) and `llm.cache` (false with `--no-cache`), which aren't config-file keys. `summariseConfig(cfg, cwd)` writes paths relative to cwd, so no home directory leaks into a published report, and shows the key only as `[redacted]`/`missing`.
- 2026-12-08 — Task 1.4 — `src/index.ts` (`defineConfig` + type exports) and the root `explorer.config.ts` (section 7 example) were created here, since the config file needs them. ESLint's JS override now also covers `.mjs`/`.cjs` (the config test fixtures).
- 2026-12-08 — Task 1.5 — `explorer report <results.json>` is registered but exits 2 with "not available yet (Task 2.11)" until the report module exists.
- 2026-12-08 — Task 1.5 — `main(argv, deps)` takes injectable deps (`loadEnv`, `loadConfig`, `run`, stdout/stderr, env, cwd), so the CLI tests stub `run()` as M-03 asks. Until Task 2.12, the default `run` is `printConfig`, which prints `summariseConfig` with `util.inspect` (hence `maxDepth: 2` literally). The entry-point guard compares realpaths, so the module can be imported by tests without running.
- 2026-12-08 — Task 1.5 — Numeric flags are parsed with `Number()` and rejected by commander when they aren't numbers. Integer and range checks are left to zod, so `--depth -1` reports `scope.maxDepth: ...`. `--provider` and `--fail-on` use commander `choices`. Usage errors from commander (unknown option, missing URL, bad choice) also exit 2. An invalid positional URL exits 2. The safety gate runs before any config loading.
- 2026-12-08 — Task 1.1 — Every dependency is pinned exactly in package.json (`--save-exact`), not just `@playwright/mcp` — this makes builds reproducible beyond what the lockfile alone gives.

## Blockers
<!-- date — task — error output — proposed fix -->

## Resume numbers (final)
<!-- filled at 4.4 -->
