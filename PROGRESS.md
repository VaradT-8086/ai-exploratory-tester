# PROGRESS

Current milestone: M0
Current task: 1.4
Last updated: 2026-12-08

## Task status
### Phase 1 — Foundation
- [x] 1.1 Repo scaffold
- [x] 1.2 Logger, hash, budget
- [x] 1.3 Core types + URL utilities
- [ ] 1.4 Config
- [ ] 1.5 CLI skeleton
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
- 2026-12-08 — Task 1.1 — Every dependency is pinned exactly in package.json (`--save-exact`), not just `@playwright/mcp` — this makes builds reproducible beyond what the lockfile alone gives.

## Blockers
<!-- date — task — error output — proposed fix -->

## Resume numbers (final)
<!-- filled at 4.4 -->
