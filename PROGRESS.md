# PROGRESS

Current milestone: M2
Current task: 2.8 Evidence
Last updated: 2026-12-08

## Task status
### Phase 1 — Foundation
- [x] 1.1 Repo scaffold
- [x] 1.2 Logger, hash, budget
- [x] 1.3 Core types + URL utilities
- [x] 1.4 Config
- [x] 1.5 CLI skeleton
- [x] 1.6 bug-zoo (B01–B10)
- [x] 1.7 CI lint + tests
- [x] CHECKPOINT M0 (approved 2026-12-08)
### Phase 2 — Deterministic core
- [x] 2.1 Queue
- [x] 2.2 Element discovery
- [x] 2.3 Interaction + SPA
- [x] 2.4 Crawl loop
- [x] 2.5 CLI wiring + integration test
- [x] CHECKPOINT M1 (approved 2026-12-08)
- [x] 2.6 Listeners
- [x] 2.7 Checks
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

### CHECKPOINT M1 — 2026-12-08 (branch `m1-crawler`, not pushed)
- **Approved 2026-12-08.** The human pushed `m1-crawler`; CI is green on GitHub and `main` now points at it. M2 starts on `m2-checks`, branched from `origin/main`.
- `npm run lint && npm run typecheck && npm test`: green, **317/317 tests, 17 files, 0 skipped**, about 43 s (`npm run build` also compiles). New in M1: queue 20, denylist 27, robots 16, spa 3, run 4, action 3, crawler-fixtures 21, crawl.zoo 7 (CLI tests: 1 changed, 1 added).
- **Route coverage: 19/19** (`bug-zoo/routes.json`, `BUGS=all`), including the menu-only `/press` (`menu "More → Press"`, 404 = B09) and the SPA tab routes `/account/profile`, `/account/orders`, `/account/settings` (kind `tab`).
- **Limits (defaults: depth 3, 50 pages, 5 per pattern):** 23 pages; pages per depth d0 1 / d1 13 / d2 8 / d3 1; the largest pattern is `/products/:id` with 5 (products 1–5, the rest skipped by the cap); `/products` + `?page=1..3` = 4. `--max-pages 5` → 5 pages, `stopReason: max-pages`. `--depth 1` → max depth 1.
- **Delete account clicks: 0** (`/__zoo/stats` after the integration test's three crawls and after both CLI runs). Each run logs `skip (denylist): "Delete account" (label matches /delete/i)` exactly once (on `/account/settings`). Form submits (Add to cart ×4, Log in, Place order, Search, Send message, Sign up) are skipped as "submit button inside a form".
- **Determinism:** a scratchpad script started bug-zoo with `startZoo({ BUGS: 'all' })` (free port, real 4 s `/search` delay), ran `tsx src/cli.ts <url> --verbose` twice, and stopped the zoo through the helper. Run 1: 23 pages, 33.7 s wall (crawl 33.0 s). Run 2: 23 pages, 33.8 s wall (crawl 32.9 s). `diff run1.txt run2.txt` → no output, exit 0 (both sha256 `2dbf8800…87a3`). The visit order from the info lines, with timings removed, is identical too (23 lines).
- Site map (stdout of both runs):
```
/  200  start
  /about-us  404  link "About us"
  /account  200  link "Account"
    /account/orders  200  tab "Orders"
    /account/profile  200  tab "Profile"
    /account/settings  200  tab "Settings"
  /cart  200  link "Cart"
    /checkout  200  link "Go to checkout"
  /contact  200  link "Contact"
  /login  200  link "Log in"
  /products  200  link "Products"
    /products/4  200  link "Trail Runners"
    /products?page=1  200  link "Page 1"
    /products?page=2  200  link "Page 2"
      /products/5  200  link "Rain Jacket"
    /products?page=3  500  link "Page 3"
  /products/1  200  link "Canvas Backpack"
  /products/2  200  link "Steel Water Bottle"
  /products/3  200  link "Wool Beanie"
  /search  200  link "Search"
  /signup  200  link "Sign up"
  /about  200  menu "More → About"
  /press  404  menu "More → Press"
```

### CHECKPOINT M0 — 2026-12-08 (branch `m0-foundation`, not merged, no remote)
- `npm run lint && npm run typecheck && npm test`: green. **215/215 tests, 9 files, 0 skipped**: url 58, integration/bug-zoo 46, cli 34, config/load 34, bug-zoo/bugs 19, hash 8, budget 7, logger 6, errors 3. A full run takes about 40 s, mostly the browser integration test.
- bug-zoo `BUGS=all`: `/about-us` 404, `/products?page=3` 500, `/api/reviews/2` 500, `/search` 4.01 s, 4/4 product images without alt, 0 contact labels, 1 low-contrast button, `/press` 404.
- bug-zoo `BUGS=none`: `/about-us` 200, `/products?page=3` 200, `/api/reviews/2` 200, `/search` 0.001 s, 0/4 images without alt, 3 contact labels, no low-contrast button, `/press` 200. In the browser: 0 axe violations, 0 console errors, 0 exceptions, 0 failed requests across 19 pages, the menu and all SPA tabs.
- CI workflow: YAML and structure valid, all steps pass locally in order. actionlint still needs to be run (blocked in this session). It hasn't run on GitHub, since there's no remote.
- **Approved 2026-12-08.** `m0-foundation` was merged into `main` and pushed by the human; CI is green on GitHub. actionlint was run manually on `.github/workflows/ci.yml`: no issues.
- Secret grep (`AIza|sk-`) outside WORKFLOW.md/docs: no matches.
- 2026-12-08 — Task 1.1 verify: `npm run typecheck && npm run lint && npm test` → exit 0 (1 test file, 1 test passed). Chromium 159.0.8154.6 installed and launches headless.
- 2026-12-08 — Task 1.2 verify: lint + typecheck + `npm test` → exit 0, 24 tests in 4 files (hash 8, budget 7, logger 6, errors 3). Placeholder test removed.
- 2026-12-08 — Task 1.3 verify: `npm test` → exit 0, 82 tests in 5 files; `url.test.ts` has 58 (normalise 26, pathOf 2, inScope 17, patternOf 13).
- 2026-12-08 — Task 1.4 verify (this task has no Verify line of its own; used the section 2 gate): lint + typecheck + `npm test` → exit 0, 116 tests in 6 files (`config/load.test.ts` 34). The exit-2 path is checked in 1.5.
- 2026-12-08 — Task 1.5 verify: `npm run dev -- http://localhost:3000 --depth 2` → prints the resolved config with `maxDepth: 2`, exit 0 (warns that GEMINI_API_KEY is unset and continues with forms disabled). `npm run dev -- https://example.com` → "Refusing to explore example.com ...", exit 2. Lint + typecheck + `npm test` → 150 tests in 7 files (`cli.test.ts` 34). `npm run build` compiles, and `node dist/cli.js` runs (exit 2 on the gate, `--version` prints 0.1.0).
- 2026-12-08 — Task 1.6 verify (`npm run zoo`, port 3000): `curl /about-us` → **404** with `BUGS=all`, **200** with `BUGS=none`. Hand spot-checks (all / none): B02 `/products?page=3` 500 / 200; B05 `GET /search` 4.01 s / 0.003 s; B09 `/press` 404 / 200. Also B03 `/api/reviews/2` 500 / 200, B06 4 of 4 / 0 of 4 product images without alt, B07 0 / 3 contact labels, B08 `btn-faint` on checkout 1 / 0. `test/integration/bug-zoo.test.ts` (real Chromium + axe) proves that with `BUGS=none` all 19 pages return 200 with **0 axe violations of any impact** (wcag2a/aa/21aa), 0 console errors, 0 exceptions and 0 failed requests, including with the More menu open and every SPA tab. Every internal link (hidden menu included) returns 200, and the forms validate (password required, name ≤ 100, emoji fine, quantity ≥ 1). With `BUGS=all`, it shows each of B01–B10 observably. `npm test` → 215 tests in 9 files.
- 2026-12-08 — Task 1.7 verify: `.github/workflows/ci.yml` parses with PyYAML. A structural check confirms the triggers are push + pull_request, `node-version-file: .nvmrc`, and steps in the order `npm ci` → lint → typecheck → Chromium install → `npm test`. Prettier is clean. The job's steps were run locally in that order on Node v22.23.5: `npm ci` (0 vulnerabilities), lint, typecheck and 215/215 tests all pass. actionlint could not be run: the Docker run on the workflow file was blocked by the session's permission system, so it still needs a manual run (see the checkpoint report). There's no remote, so nothing was pushed.
- 2026-12-08 — Task 2.1 verify: lint + typecheck + `npm test` → exit 0, 235 tests in 10 files (`crawler/queue.test.ts` 20: dedupe incl. tracking params, trailing slash, fragment and state key; each limit and its skip reason; fixed limit order; FIFO; batch order independent of input order; the pattern cap keeps the same items for any input order). The new boundary lint rule was checked with a throwaway file: a value import of `../checks/*` or `../config/load.js` from `src/crawler` fails lint, and a type-only import of `ResolvedConfig` passes.
- 2026-12-08 — Task 2.2 verify: lint + typecheck + `npm test` → exit 0, 272 tests in 12 files. `crawler/denylist.test.ts` 27: "Delete account" in any case, Remove/Log out/Logout/Sign out/Pay now/Cancel/Unsubscribe denied; More/Products/Settings/Press/Add to cart/Pay allowed; text, href (`?action=logout`) and formaction (`/api/account/delete`) checked; a submit inside a form is always denied; global regexes don't leak state. `integration/crawler-fixtures.test.ts` 10 (real Chromium on a local fixture page): only visible in-scope links are returned (off-site, mailto, javascript:, `display:none` and `/admin` excluded); a hidden `role=menuitem` link appears with kind `menu` once its menu is shown; controls come back in label order without the disabled and hidden buttons, with the More button deduped across the three selectors; a submit in a form is flagged; same-name buttons get distinct locators.
- 2026-12-08 — Task 2.3 verify (this task has no Verify line of its own; used the section 2 gate plus fixture tests): lint + typecheck + `npm test` → exit 0, 285 tests in 14 files. New: `core/action.test.ts` 3, `crawler/spa.test.ts` 3, and 7 more in `crawler-fixtures.test.ts` (17 in total, 3 consecutive runs green at about 7.7 s each). On real Chromium: a hover-only menu whose click toggles it shut is found through the hover fallback (`Shop → Hats`/`Boots`, kind `menu`); a pushState button gives `/spa-details` (kind `spa`, no state key) and the page is restored to `/spa`; hash-route tabs give `#/login`/`#/register` (kind `tab`) with distinct 12-hex state keys; a `window.open` popup is closed and `/help` is reported; `confirm` on load and `alert` on click are dismissed and logged; on the danger page, "Delete account", an aria-labelled "Remove everything" (caught by text) and a form submit are skipped with debug lines, and the only POST the server sees is `/api/refresh`; when the Refresh button gets a `formaction` of `/api/account/delete` after discovery, the live re-check skips it and the server sees no POST.
- 2026-12-08 — Task 2.4 verify (no Verify line of its own; used the section 2 gate plus fixture crawls): lint + typecheck + `npm test` → exit 0, 305 tests in 15 files, about 40 s. New: `crawler/robots.test.ts` 16, and 4 crawl tests in `crawler-fixtures.test.ts` (21 in total, about 37 s). A depth-2 crawl of the 13-page fixture site finds 14 pages (`/spa` twice through its hash tabs, with distinct ids) in about 14 s. Two consecutive crawls give identical rows (path, depth, parent, kind, label, status) and identical page ids. Hooks run once per page. No POST other than the harmless `/api/refresh`. "Delete account" is logged as skipped. `maxPages: 3` → 3 pages and `stopReason: 'max-pages'`. `--depth 1` → max depth 1. An `onPage` hook that throws is recorded in `failures` and the crawl continues.
- 2026-12-08 — Task 2.5 verify: `test/integration/crawl.zoo.test.ts` (bug-zoo `BUGS=all`, `ZOO_SEARCH_DELAY_MS=800`, free port, schema defaults from an empty cwd) → 7/7 in about 44 s. Coverage **19/19** routes of `bug-zoo/routes.json`. 23 pages ≤ 50, max depth 3, at most 5 per pattern (`/products/:id`), unique ids and URLs, `stopReason: 'done'`, no failures. `/press` reached as `menu "More → Press"` (404, B09), the three `/account/*` routes as `tab` (Profile/Orders/Settings). `/__zoo/stats` → `deleteAccountClicks: 0`, and the log contains `skip (denylist): "Delete account" (label matches /delete/i)`. `--max-pages 5` → 5 pages, `max-pages`. `--depth 1` → max depth 1, still 0 delete clicks. A CLI run (`tsx src/cli.ts <zoo>`, real 4 s search delay) prints the 23-page tree in 33.5 s. After adding the `/checkout` link to `cart.ejs`, `test/integration/bug-zoo.test.ts` is 46/46 again: with `BUGS=none`, `/cart` and `/checkout` give 0 axe violations, 0 console errors, 0 exceptions and 0 failed requests, and every internal link (the new one included) returns 200. Full gate: lint, typecheck, build and `npm test` → 317 tests in 17 files, about 43 s.
- 2026-12-08 — Task 2.6 verify (no Verify line of its own; used the section 2 gate plus tests): lint + typecheck + `npm test` → exit 0, 325 tests in 19 files, about 43 s. New: `checks/attach.test.ts` 7 (fake page emitter: only status ≥ 400 responses kept, failed requests with error text, console `error` only with its location URL, page errors with name/message/stack, every event tagged with the `currentAction` in progress, plain JSON round trip) and `integration/checks-fixtures.test.ts` 1 (real Chromium: a load-time `TypeError`, a load-time 500 fetch and a console error are caught because the listeners go on before `goto`; a 503 fetch during a click carries `action: 'button: Load more'`; Chromium's own `Failed to load resource` console lines carry the failing resource's URL as `locationUrl`).
- 2026-12-08 — Task 2.7 verify (no Verify line of its own; section 2 gate plus tests): lint + typecheck + `npm test` → exit 0, 386 tests in 21 files, about 43 s. New: `checks/checks.test.ts` 43 and `checks/links.test.ts` 20 (pure, no browser), plus 1 `createPageChecks` test in `checks-fixtures.test.ts`, 1 queue test, 2 CLI/config tests, and the crawl fixture test now checks the hook order and the `(200, 4242ms, 2 issues)` log format. The pure checks run over **visits recorded from bug-zoo `BUGS=all`** (`test/fixtures/checks/*.json`, origin rewritten to `localhost:3000`): `/about-us` → only `http-error` 404 (the console's own `Failed to load resource` line is not repeated); `/products/2` → `api-failure` `GET /api/reviews/2 → 500` on page load + `a11y image-alt`; `/cart` → `page-exception` `TypeError: …` from `app.js`; `/account` + Orders tab → `page-exception` from `spa.js` tagged `tab: Orders`; `/search` (1.2 s delay, threshold 1 s) → `slow-page` with the timing; `/contact` → `label`; `/checkout` → `color-contrast`. Real Chromium + real axe on a fixture page: `loadMs` comes from navigation timing, the 4 expected findings, a dead local link becomes `broken-link`, and `https://example.com` is skipped without `--i-have-permission`.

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
- 2026-12-08 — Task 1.6 — `bugs.json` `match.type` may be an array (any-of). B01/B09 use `["broken-link", "http-error"]`: the footer link and the Press item are in scope, so M-06 will crawl them and report `http-error`, while section 13 calls them `broken-link`. B10 uses `["page-exception", "console-error"]`, as section 13 lists both. Each entry also has a `description`. The scorer (2.10) must accept both forms.
- 2026-12-08 — Task 1.6 — B14 is matched on `/products/` (the add-to-cart quantity form). Section 13 doesn't name a page; revisit in 3.0.
- 2026-12-08 — Task 1.6 — Bug placement: B01 = the footer always links to `/about-us`, which is a 200 alias of `/about` when the bug is off (this is what makes the 1.6 verify curl return 200 with `BUGS=none`). B09 = `/press` exists only when the bug is off. B04/B10 are client-side and read the enabled IDs from `<body data-bugs>`. The SPA uses `role="tab"` buttons with `pushState` (not links), so its routes are only reachable by clicking, which exercises CR-4/CR-6. "Delete account" POSTs `/api/account/delete`, counted at `/__zoo/stats`.
- 2026-12-08 — Task 1.6 — Phase 1 forms already validate correctly (section 13's clean behaviour), through `/api/signup`, `/api/login` (added; it isn't in section 13's API list), `/api/contact`, `/api/cart` and `/api/checkout`. The B11–B14 branches are left for Task 3.0. With `BUGS=all` the startup line lists B11–B14 as enabled, but they have no code yet.
- 2026-12-08 — Task 1.6 — Test support: `ZOO_SEARCH_DELAY_MS` overrides B05's 4 s delay (tests use 800 ms), and `PORT=0` picks a free port, which the server prints. `bug-zoo/bugs.d.ts` types `bugs.js` for the TS tests. Unknown `BUGS` names make the server refuse to start. Vitest timeouts were raised to 30 s for the integration tests. `test/integration/bug-zoo.test.ts` launches Chromium, so CI needs `npx playwright install --with-deps chromium` (see 1.7).
- 2026-12-08 — Task 1.6 — bug-zoo's JS stays outside ESLint (it was already ignored in 1.1; it's plain browser/Node JS and would need the `globals` package). Prettier checks it.
- 2026-12-08 — Task 1.7 — The CI job adds `npx playwright install --with-deps chromium` before `npm test` (Task 1.7 lists only `npm ci`, lint, typecheck and test), because `test/integration/bug-zoo.test.ts` needs a browser. It also adds `permissions: contents: read`, a per-ref `concurrency` group that cancels superseded runs, a 15-minute timeout, and npm caching through `actions/setup-node`. It uses `actions/checkout@v7` and `actions/setup-node@v7` (the latest majors per `git ls-remote` on 2026-12-08).
- 2026-12-08 — Task 1.1 — Every dependency is pinned exactly in package.json (`--save-exact`), not just `@playwright/mcp` — this makes builds reproducible beyond what the lockfile alone gives.
- 2026-12-08 — Task 2.1 — `CrawlQueue` adds `pushBatch(items)`, which sorts one discovery step's items by dedupe key before pushing (the "ties broken by URL string" rule), plus `markSeen(key)` and `skipped()`. `skipped()` lists in-scope URLs dropped by a limit (not duplicates), for M2's "in-scope links not crawled" check. `maxPages` counts accepted items, so the queue never holds more than the budget can visit.
- 2026-12-08 — Task 2.1 — The per-pattern cap uses `capPattern(url)`, which is `patternOf` except that hash routes (`/#/product/7`) get their own pattern (`/#/product/:id`). Otherwise every route of a hash-routed SPA (Juice Shop) would share the `/` pattern and stop at 5.
- 2026-12-08 — Task 2.1 — Added the section 8 module-boundary rule (`@typescript-eslint/no-restricted-imports` in `eslint.config.js`). Section 8 says it's enforced, but M0 didn't add it. `core` may not import `../*`. `crawler`/`checks`/`store`/`report`/`llm` may not import other feature modules, `run.js` or `cli.js`, and may import `../config/*` only as types. agent/flows rules wait for Phase 3.
- 2026-12-08 — Task 2.2 — `discover()` doesn't filter the denylist itself. It returns every candidate with the fields `isDenied` needs (label, text, href, formaction, `submitInForm`), and the caller filters and logs `skip (denylist): "…"`. Links come first in document order, then controls in label order (label → kind → DOM index). A control's name comes from the first line of `locator.ariaSnapshot()` (Playwright's accessible-name computation), with the inner text as the fallback. Its click locator is `getByRole(role, { name, exact: true }).nth(k)`. Elements that match only `[aria-haspopup]`/`[aria-expanded="false"]` (no button/menuitem/tab role) use their CSS-selector index. Elements are deduped across selectors by DOM path. `<a href role=menuitem>` is a link (kind `menu`), queued by URL and never clicked.
- 2026-12-08 — Task 2.2 — Added `test/helpers/site.ts` (a static fixture server on a free port that records every POST) and `test/fixtures/crawler/*.html`. Browser-based discovery tests live in `test/integration/crawler-fixtures.test.ts`, since they need Chromium.
- 2026-12-08 — Task 2.3 — Interaction lives in a new file, `crawler/interact.ts`, not listed in section 4. `exploreInteractions()` is the crawler's only call site for `click`/`hover`. It checks the denylist on the discovery data, then again on the live element just before acting (aria-label, innerText, href, formaction, submit-in-form). An element whose locator no longer resolves is skipped as "gone". `guard(context, page, log)` dismisses dialogs, closes popups and new tabs while keeping their URLs, and counts in-flight requests. `settle()` = `load`, then 300 ms with no requests in flight, capped at 2 s (instead of `networkidle`, which resolves immediately when a click starts a fetch after the page went idle). `restore()` = `goBack`, `waitForURL` (2 s), and `goto` as the fallback.
- 2026-12-08 — Task 2.3 — Every interaction after the first on a page starts from a fresh `goto(pageUrl)`, so an open menu or a swapped view can't affect the next candidate, which keeps the order deterministic. Finds from revealed links are labelled `<control> → <link>` (e.g. `More → Press`). A link revealed by a tab gets kind `tab`; by a popup/menu control, `menu`; otherwise `button`. A URL change has kind `tab`/`menu` from the control, or `spa` for a same-document pushState from a button, otherwise `button`.
- 2026-12-08 — Task 2.3 — Dedupe/SPA key, as approved in the M1 plan: a change of the *normalised* URL is keyed by the URL alone (a `goto` reproduces it, and it avoids visiting `/account` twice via the Overview tab). Only hash-only changes carry a `stateKey`. The state key is `shortHash` of the `role "name"` lines of the `main` (or `body`) aria snapshot, with attributes and plain text dropped, so "Loading…" doesn't change it.
- 2026-12-08 — Task 2.3 — `currentAction` lives in a new `core/action.ts` (a WeakMap keyed by page), since `checks` (M2) must read it and may not import `crawler`.
- 2026-12-08 — Task 2.4 — `crawl(cfg, hooks, budget, log, opts?)` returns `CrawlResult { pages, stopReason, skipped, failures }` rather than `PageRecord[]`, so the stop reason, the limit-skipped URLs (M2 link checks) and per-page failures (M2 `page-exception` issues) reach the caller. Hooks are `beforePage(page, context, item)` (before `goto`, for M2 listeners and tracing), `onForm(page, record)` (after load) and `onPage(page, record)` (after discovery and interactions). `opts.launch` injects the browser. `cfg` is a structural `CrawlConfig` that `ResolvedConfig` satisfies, so the crawler only type-depends on what it reads.
- 2026-12-08 — Task 2.4 — Stop reasons: the crawl checks `budget.exhausted()` before each page but ignores `max-llm-calls` (that budget belongs to the form phase, and `maxLlmCalls: 0` must not stop a `--no-forms` crawl). If the queue empties after refusing pages for `maxPages`, the stop reason is `max-pages`, not `done`. `loadMs` is wall-clock time around `goto` for now (M2 switches it to navigation timing). After `load`, `settle` waits for 300 ms of network quiet, capped at 5 s.
- 2026-12-08 — Task 2.4 — Links are filtered by the denylist too, before queueing (a GET to `/account/delete` can be destructive), and their fragment is dropped (`#main` is the same page). Hash routes only come from interactions. Redirect targets are marked seen. After an interaction, the page is reset only if its URL or whole-page aria snapshot differs from the fresh state, which saves a reload for clicks that changed nothing.
- 2026-12-08 — Task 2.4 — `isLocalTarget` moved from `cli.ts` to `core/url.ts` (the CLI imports and re-exports it), so the crawler can skip robots.txt for local targets without importing the CLI. robots.txt is a new `crawler/robots.ts`: only the `User-agent: *` group, Disallow prefixes with `*` and `$`, Allow ignored (errs towards crawling less), and any fetch failure means no rules.
- 2026-12-08 — Task 2.5 — bug-zoo: `cart.ejs` now has a server-rendered "Go to checkout" link next to "Continue shopping" (approved in the M1 plan). Before this, `/checkout` was unreachable for a crawler: the only link was rendered client-side when the cart had items, and B04 throws before that line. M2 needs `/checkout` crawled for B08. B04 is unaffected.
- 2026-12-08 — Task 2.5 — `bug-zoo/routes.json` has 19 routes (the M1 plan said 21; that was a miscount of the same list): `{ path, via: link|menu|tab }`. A path with `:id` matches by `patternOf`; other paths match `pathOf` (path + query). `/products?page=1` and `/about` count as separate routes. `/about` is also reachable as an in-page link, but the crawler first meets it through the More menu.
- 2026-12-08 — Task 2.5 — The integration test starts bug-zoo with the existing `startZoo` helper on a free port (not 3100) and `ZOO_SEARCH_DELAY_MS=800`. It loads the config from an empty temp dir, so it uses the schema defaults, not the repo's `explorer.config.ts`.
- 2026-12-08 — Task 2.5 — The CLI's default action is now `run()` from `src/run.ts`, which crawls and prints the site map tree to stdout (path, status, reach kind and label, no timings, so runs diff cleanly). Progress and the summary go to stderr. `printConfig` was replaced by `configText()`, logged at debug level as `resolved config:` with `--verbose`. The Task 1.5 CLI test now checks that output on stderr with `--verbose`, plus a new test that it's absent without the flag. `run(cfg, log, deps?)` takes `stdout`/`crawl` for tests.
- 2026-12-08 — Task 2.6 — `PageEvents` keeps only responses with status ≥ 400 (all resource types) and console messages of type `error`; the document check (2.7) uses the visit's own navigation status, so successful documents aren't buffered. Each event carries the `currentAction` at the time it fired (absent = caused by the page load). `test/helpers/site.ts` `startSite(dir, statuses)` can now answer fixed paths with a fixed status (used for 500/503 API fixtures).
- 2026-12-08 — Task 2.7 — Checks return a `Finding` (`type`, `title`, `message`, `evidence`, optional `screenshot`/`trace`), a new additive type in `core/types.ts`. The store (2.9) turns findings into `Issue`s and assigns severity, fingerprint, id, occurrences and pageIds, since severity and grouping live in `store/` and checks may not import store.
- 2026-12-08 — Task 2.7 — New crawler hook `afterLoad(page, record)`, called right after the first load settles (before `onForm` and before any interaction). Interactions re-`goto` the page, so navigation timing and axe must run here to see the first load. It may update `record.loadMs`. The crawler's info line now ends with the issue count: `(200, 812ms, 2 issues)` (section 5).
- 2026-12-08 — Task 2.7 — `loadMs` = `loadEventEnd − startTime` of the `PerformanceNavigationTiming` entry (= `loadEventEnd − navigationStart`); the wall-clock `goto` time stays as the fallback. The page function in `readNavTiming` has no named helpers: tsx/esbuild wraps them in `__name()`, which doesn't exist in the browser (found while recording fixtures under tsx).
- 2026-12-08 — Task 2.7 — Classification details: the document check uses the visit's own navigation status only (not the re-loads between interactions). `api-failure` covers fetch/xhr; `net::ERR_ABORTED` is ignored entirely (the crawler's own re-navigation cancels in-flight fetches, and we can't tell those apart). Repeats within one page visit (same call, same exception, same console text) are reported once, keeping the first (page-load) occurrence. Chromium's `Failed to load resource` console line is dropped when its URL is already reported by the document or API check; for other resources (e.g. a broken image) it stays a `console-error`, since nothing else reports it. `page-exception` message is `Name: message`, and its evidence has `source` = the top stack frame's script URL. A crashing check becomes a `page-exception` with `evidence.phase` (`check:a11y`, …).
- 2026-12-08 — Task 2.7 — Link checks (`checkOutboundLinks`) run once at the end of the crawl over collected targets instead of per live page: `CrawlResult.skipped` (now with `parentId`, so each URL keeps its referrers) minus visited URLs, plus each page's off-scope `a[href]`s (read from the DOM in `after()`, hidden menus included). Off-scope links are never requested when they match the denylist or are on an allowed host but excluded. Other hosts are requested only with `--i-have-permission` (human decision at M2 planning; local hosts always), carried as the runtime field `ResolvedConfig.safety.iHavePermission`. HEAD with redirects followed, GET on 405/501, 5 s timeout, concurrency 4, results ordered by URL; one `broken-link` finding per referring page.

## Blockers
<!-- date — task — error output — proposed fix -->

## Resume numbers (final)
<!-- filled at 4.4 -->
