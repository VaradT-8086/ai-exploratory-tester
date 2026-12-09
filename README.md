# ai-exploratory-tester

[![CI](https://github.com/VaradT-8086/ai-exploratory-tester/actions/workflows/ci.yml/badge.svg)](https://github.com/VaradT-8086/ai-exploratory-tester/actions/workflows/ci.yml)
[![Explore](https://github.com/VaradT-8086/ai-exploratory-tester/actions/workflows/explore.yml/badge.svg)](https://github.com/VaradT-8086/ai-exploratory-tester/actions/workflows/explore.yml)

`explorer` is a TypeScript CLI for exploratory testing of a web app. Give it a URL and it maps the app with Playwright, checks every page for broken links, server errors, failed API calls, console errors, uncaught exceptions, slow loads and accessibility violations, then lets an LLM probe the forms through the Playwright MCP server with realistic and edge-case input. The flows it discovers become Playwright regression tests, which are kept only if they pass. Everything ends up in one self-contained HTML report plus a `results.json`.

It is measured against **bug-zoo**, a small demo shop in this repo with 14 switchable seeded bugs and an answer key. With the default model (Gemini 3.1 Flash-Lite) a run finds **13 of the 14 bugs with 2 false positives**, a cold run costs about **$0.04** at paid-tier prices, and a re-run from the cache makes **0 LLM calls**.

![Demo: a bug-zoo run, the report, an issue with its screenshot and trace, and a generated test](docs/demo.gif)

**Live report:** https://varadt-8086.github.io/ai-exploratory-tester/ (a bug-zoo run published by the Explore workflow, page checks only; see limitations).

## Quick start

Node.js 22 (`nvm use`). On a fresh Linux machine use `npx playwright install --with-deps chromium`.

```sh
npm ci && npx playwright install chromium
npm run zoo &          # starts the demo app on http://localhost:3000
GEMINI_API_KEY=... npx tsx src/cli.ts http://localhost:3000
```

Then open `report/index.html`. The command exits with 1 on bug-zoo: it has critical bugs, and `--fail-on` defaults to `critical`. Without a key the run skips form probing (it says so and makes no LLM calls); the page checks still run. A key can also go in `.env` (see `.env.example`). `npm run score` compares `report/results.json` with the answer key.

## How it works

```mermaid
flowchart LR
  CLI[cli + config] --> RUN[orchestrator]
  RUN --> CRAWL[crawler<br/>links, menus, SPA routes]
  CRAWL --> CHECKS[page checks<br/>HTTP, API, console, exceptions,<br/>timing, axe, screenshot + trace]
  CRAWL --> FORMS[form detection]
  FORMS --> PROBE[form probing]
  PROBE --> PLAN[plan: LLM]
  PROBE --> ACT[act: LLM drives<br/>Playwright MCP]
  PROBE --> REPLAY[replay: no LLM]
  PROBE --> JUDGE[judge: rules, then LLM]
  PROBE --> FLOWS[flows: label, codegen,<br/>verify with Playwright]
  CHECKS --> STORE[store: group issues,<br/>severity]
  JUDGE --> STORE
  FLOWS --> STORE
  STORE --> OUT[results.json +<br/>report/index.html]
```

1. **Crawl.** A Playwright crawler follows links, opens menus (click or hover), clicks tabs and buttons, and follows pushState and `#/` routes, within the allowed domains, a depth limit (3), a page limit (50) and at most 5 pages per URL pattern. Crawl order is deterministic. Buttons whose label matches the denylist (`delete`, `remove`, `log out`, `pay now`, …) and form submits are never clicked by the crawler.
2. **Check.** Listeners are attached before each page loads. Every page gets the checks below, and a page with issues gets a full-page screenshot and a Playwright trace.
3. **Probe forms.** Each detected form (at most 10, by priority: signup, checkout, login, add to cart, contact, search) goes through plan → act → replay → judge (see [LLM design](#llm-design)).
4. **Generate tests.** Forms are labelled as flows (signup, login, search, add to cart, checkout). Each flow becomes a Playwright spec: the happy path, one test per edge case that the app handled correctly, and derived "only this field empty" tests. Every spec is run before it is written; failing tests are dropped and listed with their error. Specs land in `generated-tests/pending/` for a human to review.
5. **Report.** Issues are grouped across pages, given a severity and written to `results.json`, then rendered into `report/index.html`: site map, issues with screenshots and trace commands, form verdicts and generated tests. The report works offline from `file://`. The exit code follows `--fail-on` (default `critical`).

## What it checks

| Check         | What becomes an issue                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Documents     | A page or in-scope link answering 4xx or 5xx (`http-error`, `broken-link`)                                               |
| API calls     | A fetch/XHR answering ≥ 400 or failing (`api-failure`), tagged with the click that caused it                             |
| Console       | `console.error` messages (`console-error`)                                                                               |
| Exceptions    | Uncaught exceptions and unhandled rejections (`page-exception`)                                                          |
| Timing        | A page whose load takes longer than 3 s (`slow-page`)                                                                    |
| Accessibility | axe-core violations of WCAG 2.0/2.1 A and AA (`a11y`), one issue per rule                                                |
| Forms         | Input the app handles wrongly: a crash, invalid input accepted, valid input rejected, a wrong result (`form-unexpected`) |

## LLM design

Four steps per form. Only plan, act and judge call the model.

- **Plan** (1 call): the form's accessibility snapshot → its purpose, its flow kind, one realistic input set and up to six edge cases (empty fields, very long text, unicode and emoji, wrong types, boundary numbers, whitespace only).
- **Act** (a few calls): the model fills and submits the form with the realistic set through Playwright MCP. It sees 8 tools (navigate, snapshot, click, type, fill_form, select_option, press_key, wait_for); `browser_run_code_unsafe`, `browser_evaluate` and everything else are refused. Out-of-scope navigation and denylisted clicks are refused too.
- **Replay** (no LLM): every edge set is typed into the same form using the locators recorded in the act step.
- **Judge** (0 or 1 call per set): the evidence after the submit (new requests, console errors, an excerpt of the page) is judged against the input. A 5xx response or an uncaught error is a crash by rule, without a model call. An "unexpected" verdict must quote text that is really in the evidence, or it is downgraded.

**Cache.** Every request is keyed by a hash of provider, model, prompt version, messages, tools, schema and temperature, and stored on disk (`.explorer-cache/`). A re-run of the same app state makes no calls. Prompts are versioned files (`src/agent/prompts/*.v1.md`), frozen since the first real run.

**Providers.** Gemini through `@google/genai` is the default. An OpenAI adapter is included (`--provider openai`, or `explorer.openai-compat.config.ts` for any OpenAI-compatible endpoint). Free-tier limits are respected with a request rate limit (12 per minute by default).

## Results on bug-zoo

bug-zoo (`bug-zoo/`, `npm run zoo`) is an Express shop with 14 seeded bugs, switchable with `BUGS=all|none|B03,B11`. Its answer key is `bug-zoo/bugs.json`; `scripts/score.ts` matches issues to bugs and counts everything else as a false positive.

**Score** (`BUGS=all`, Gemini 3.1 Flash-Lite, the final M4 run):

|                                                                                                                                     | Found     |                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page bugs (B01–B10: broken links, 500s, a failing API, exceptions, a slow page, three a11y bugs, a 404 behind a menu, an SPA error) | **10/10** | 0 false positives                                                                                                                                                |
| Form bugs (B11–B14)                                                                                                                 | **3/4**   | B12 (500 on a 266-character name), B13 (stack trace on an emoji message), B14 (zero and negative quantities accepted). **B11 (empty password accepted) missed.** |
| False positives                                                                                                                     | **2**     | search "whitespace only" judged as accepting invalid input; add to cart "realistic" judged a wrong total (the $98.00 was right: the cart already held an item)   |

**Cost and time** (estimates at paid-tier prices; the runs were made on the free tier):

| Run                             | LLM requests          | Tokens in / out | Est. cost | Wall time |
| ------------------------------- | --------------------- | --------------- | --------- | --------- |
| Cold, Gemini native             | 63 (+ 2 cache hits)   | 108,616 / 5,944 | $0.0361   | 539.9 s   |
| Cold, OpenAI-compatible adapter | 65                    | 109,886 / 6,106 | $0.0366   | 478.7 s   |
| Warm (same app state, cache)    | **0** (65 cache hits) | 0               | $0        | 159.0 s   |
| Page checks only (`--no-forms`) | 0                     | 0               | $0        | 56.5 s    |

Most of a cold run is the form phase (482 of 540 s), paced at 12 requests per minute for the free tier. The adapter comparison uses **the same model (Gemini), through two API adapters (Gemini native and OpenAI-compatible)**, not two vendors: both gave identical plans and verdicts for all 36 input sets and found the same 3 form bugs.

**Generated tests and the regression proof.** Generation runs on the clean app (`BUGS=none`), so every test asserts correct behaviour. That run produced **4 flows and 37 tests, all passing, 0 dropped**: signup 11 (7 from probed input sets, 4 derived), checkout 14 (with 4 add-to-cart quantity tests), login 8, search 4. They are committed in `tests/regression/bug-zoo/` and CI runs `scripts/regression-proof.ts` on them: each spec must pass on the clean app twice and with an unrelated bug, and with its own bug switched on, a test related to that bug must fail.

| Spec          | Run                         | BUGS            | Result     | Failed tests                                                            |
| ------------- | --------------------------- | --------------- | ---------- | ----------------------------------------------------------------------- |
| signup        | clean, clean again, control | none, none, B01 | all passed | —                                                                       |
| signup        | bug                         | B11             | 1 failed   | ★ only Password + Confirm password empty (derived)                      |
| signup        | bug                         | B12             | 1 failed   | ★ very long name                                                        |
| checkout      | clean, clean again, control | none, none, B01 | all passed | —                                                                       |
| checkout      | bug                         | B14             | 4 failed   | ★ zero quantity, ★ negative quantity, empty quantity, very long address |
| login, search | clean, clean again, control | none, none, B01 | all passed | —                                                                       |

15 rows, 0 wrong, 69 s. ★ = a test related to the bug. **B11 is caught by a derived regression test, not found by probing**: the M4 score above stays 3/4. The two unstarred B14 failures are knock-on effects: B14 accepts an empty quantity too, and the zero/negative cart lines break a later checkout total (see limitations).

### A generated test

The test that catches B11, from `tests/regression/bug-zoo/signup.spec.ts`:

```ts
test('signup: only Password + Confirm password empty (derived) → shows "Please fix the highlighted fields."', async ({
  page,
}) => {
  await page.goto('/signup');
  await page.getByRole('textbox', { name: 'Name' }).fill('Jane Doe');
  await page.getByRole('textbox', { name: 'Email' }).fill(uniqueEmail(10));
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill('');
  await page.getByRole('textbox', { name: 'Confirm password' }).fill('');
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page.getByRole('status')).toContainText('Please fix the highlighted fields.');
});
```

Locators are the ones recorded during probing (only `getBy…` locators are reused; CSS and `nth()` ones are not), page text is asserted only inside the status or alert element it came from, and numbers in it become `\d+`.

## OWASP Juice Shop

Juice Shop `v20.5.0` runs locally in Docker on port 3001 with `explorer.juice-shop.config.ts`, starting at `http://localhost:3001/#/login`. The storage state `examples/juice-shop.storage.json` holds the two cookies that dismiss the welcome dialog and the cookie banner, which would otherwise block every click.

- A cold run probed the register and login forms: **23 LLM requests, est. $0.0205, 514.7 s**, and **7 verified tests** (signup 3, login 4; 2 derived login tests dropped, see limitations).
- The committed specs in `tests/regression/juice-shop/` come from two runs (signup from that cold run, login from a later warm run): 8 tests, all passing on a fresh container.
- The **Juice Shop** workflow (manual) runs them, then explorer, on a fresh container each time.

These numbers predate the `#/` reload and the browser host rule (see limitations). The crawl from `/#/login` now reaches 11 pages instead of 4.

## CI and the live report

- **CI** (every push and pull request, no LLM, no secrets): lint, typecheck, build and 722 unit tests; 115 integration tests against bug-zoo and fixture sites in real Chromium; and the regression proof on the 37 committed tests.
- **Explore** (push to `main`, or by hand): explorer on bug-zoo with the score in the job summary. Push runs and manual runs with `llm: false` make no LLM calls. A manual run with `llm: true` probes forms using the `GEMINI_API_KEY` repository secret, with a hard cap (`max_llm_calls`, default 70, at most 80) and the LLM cache kept between runs. Manual runs on `main` publish the report to GitHub Pages; a run without form probing is labelled as such in the report.
- **Juice Shop** (by hand only): see above.

Only `index.html`, `results.json` and screenshots are published. `scripts/publish-check.ts` copies exactly those and fails the job if any of them contains an API-key pattern, the exact value of the key, or an absolute path. Traces are never published to Pages, since they contain source paths. They stay in the workflow's artifact for 14 days.

## Configuration

The repo's `explorer.config.ts` (every key is optional; without `allowedDomains` the URL's own host is used):

```ts
import { defineConfig } from './src/index.js';

export default defineConfig({
  baseURL: 'http://localhost:3000',
  scope: {
    allowedDomains: ['localhost'],
    include: ['^/'],
    exclude: ['^/admin', 'logout'], // regexes on path + query
    maxDepth: 3,
    maxPages: 50,
    maxPerPattern: 5, // e.g. at most 5 of /products/:id
    maxRunMinutes: 10,
  },
  auth: { storageState: undefined }, // Playwright storage state (cookies, logins)
  safety: {
    denylist: ['delete', 'remove', 'log ?out', 'sign ?out', 'pay now', 'cancel', 'unsubscribe'],
  },
  checks: {
    slowPageMs: 3000,
    axeTags: ['wcag2a', 'wcag2aa', 'wcag21aa'],
    ignoreConsole: ['favicon.ico'],
  },
  llm: {
    provider: 'gemini', // or 'openai'
    model: 'gemini-3.1-flash-lite',
    smartJudgeModel: 'gemini-3.6-flash', // used with --smart
    temperature: 0,
    maxLlmCalls: 150,
    maxAgentSteps: 15,
    maxFormSets: 7, // 1 realistic + up to 6 edge cases
    cacheDir: '.explorer-cache',
    maxRpm: 12,
  },
  forms: { enabled: true, maxForms: 10 },
  tests: {
    enabled: true,
    outDir: 'generated-tests/pending',
    flows: ['signup', 'login', 'search', 'add-to-cart', 'checkout'],
  },
  report: { outDir: 'report', failOn: 'critical' },
});
```

Command-line flags override the file: `--depth`, `--max-pages`, `--max-minutes`, `--provider`, `--model`, `--smart`, `--no-forms`, `--no-tests`, `--no-cache`, `--storage-state`, `--out`, `--fail-on`, `--verbose`. `explorer report <results.json>` rebuilds the HTML. Exit codes: 0 fine, 1 issues at or above `--fail-on`, 2 config or usage error, 3 fatal error, 130 interrupted (Ctrl-C still writes partial results and the report).

## Safety

- **Local targets only** unless `--i-have-permission` is passed. During development the tool only ran against localhost: bug-zoo, fixture sites and Juice Shop in Docker.
- **The browser can't leave a local scope.** When every allowed domain is `localhost`, `127.0.0.1` or `[::1]`, Chromium is started with a host-resolver rule under which every other host fails to resolve. This applies to the crawler, the MCP browser and generated-test runs, and covers redirects, sub-resources, fetches and IP addresses. Such requests are listed in `results.json` as "blocked by scope" and are not reported as issues. This network-level blocking applies only to local-only scopes: with `--i-have-permission` and another domain, the browser is not restricted.
- **Destructive controls are never clicked.** The denylist is checked on the label, text, `href` and `formaction`, and again on the live element just before the click. bug-zoo counts clicks on its "Delete account" button: 0 in every crawl checked.
- **The model gets a fixed tool list.** It can't run code in the page, and out-of-scope navigation is refused.
- **Keys stay in env vars** (`GEMINI_API_KEY`, `OPENAI_API_KEY`). They are never logged, cached or written to the report. Tests never call a real LLM: real providers refuse to start under Vitest.

## Limitations

- **B11 is caught by a derived regression test, not by probing.** The model's signup edge cases emptied all fields at once, never the password alone, so probing missed it (score 3/4). Codegen's "only this field empty" tests catch it on a regression run.
- **The judge makes mistakes.** Two false positives on bug-zoo (above). It sees only the evidence after the submit, not the state before it, so the add-to-cart total looked wrong to it.
- **The probe doesn't set up preconditions** such as a filled cart or a logged-in user. Each input set starts from whatever state the previous ones left.
- **Tests aren't isolated on apps with server-side state.** In the B14 row above, the zero and negative add-to-cart tests leave cart lines that make a later checkout test fail. A warm re-run is cache-only only if the app's state is reset first: on Juice Shop a second run spent 20 requests, because the first had registered the users.
- **`--smart` is barely tested.** The stronger judge model was checked with one call; the free tier's 20 requests a day can't complete a run.
- **The provider comparison is the same model (Gemini) through two API adapters** (Gemini native and OpenAI-compatible), not two vendors. There was no OpenAI key.
- **Juice Shop needs the `/#/login` start URL.** Its Login entry is a button inside the account menu, two clicks deep, and the crawler doesn't click through a revealed menu's buttons. From `/` it reaches 9 pages but not the forms.
- **Disabled submit buttons give no tests.** Juice Shop disables Register and Login until the input is valid. The edge sets that need a click become errors, and the derived tests that would click are dropped after a timeout.
- **The Juice Shop "unicode and emoji" login crash is unverified.** The browser's `fetch` refused a non-ISO-8859-1 header value for `user😊@example.com`. Whether that is a real Juice Shop bug wasn't checked.
- **The committed Juice Shop specs come from mixed runs** (signup cold, login warm).
- **"Generated tests catch a regression" is proven on bug-zoo only.** Juice Shop has no switchable bugs to prove it with.
- **Traces aren't on Pages,** only in the workflow artifact.
- **A page whose redirect was blocked** shows in the site map with status 0. Its target is in `results.json` → `blocked`.
- **No LLM run has succeeded on a GitHub runner yet.** On 2026-12-09 two manual Explore runs with `llm: true` completed, but every form got an `llm-error`: the Gemini free tier answered the runner with 503 "high demand" and 504 (14 requests in total, est. $0.01). Retries with backoff ran, the failures were recorded as issues, and the call cap and the publish check held. So the live report covers page checks only, and the LLM results in this README come from local runs.

## Roadmap

- Assert `toBeDisabled()` for submit buttons disabled by invalid input, instead of dropping those tests.
- Setup steps per form (fill the cart before checkout, log in before account forms) and a "before submit" excerpt for the judge.
- Reset or isolate app state between generated tests.
- Click through buttons revealed by menus, so Juice Shop's account menu → Login is reached from `/`.
- A second vendor in the provider comparison, and `--smart` on a paid tier.
- A longer backoff or a fallback model when the provider answers 503.

## Repository

```
src/            the CLI: crawler, checks, store, report, llm, agent (probing), flows (tests)
bug-zoo/        the demo shop, its seeded bugs and answer key (bugs.json)
tests/regression/  reviewed generated tests (bug-zoo, Juice Shop)
generated-tests/   Playwright config; pending/ holds new specs for review (not committed)
scripts/        score.ts, regression-proof.ts, publish-check.ts, llm-smoke.ts
test/           Vitest unit and integration tests
```

`npm test` runs everything (about 95 s); `npm run test:unit` takes 2 s without a browser.
