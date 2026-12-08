# WORKFLOW.md — AI-Assisted Exploratory Testing Crawler

> This file is the build plan for the whole project. Read it fully before writing any code. Work through it top to bottom, one task at a time, and follow the rules in section 2 for every task.
>
> Source documents: *Spec, Requirements & Objectives* (requirement IDs CR-, CHK-, AI-, GEN-, REP-, CI-, NF-) and *Phases, Modules and Design Decisions* (v1.0, 8 Dec 2026). If this file and those documents disagree, this file wins. Add a note to the progress log when that happens.

---

## Contents

0. [How to work with this file](#0-how-to-work-with-this-file)
1. [Project summary](#1-project-summary)
2. [Ground rules](#2-ground-rules)
3. [Fixed design decisions](#3-fixed-design-decisions)
4. [Repository layout](#4-repository-layout)
5. [Engineering conventions](#5-engineering-conventions)
6. [Core types and contracts](#6-core-types-and-contracts)
7. [Configuration](#7-configuration)
8. [Module specifications](#8-module-specifications) (12 modules, M-01 to M-12)
9. [Phase 1 — Foundation (M0)](#9-phase-1--foundation-m0)
10. [Phase 2 — Deterministic core (M1–M3)](#10-phase-2--deterministic-core-m1m3)
11. [Phase 3 — AI layer (M4–M5)](#11-phase-3--ai-layer-m4m5)
12. [Phase 4 — Ship (M6)](#12-phase-4--ship-m6)
13. [bug-zoo specification](#13-bug-zoo-specification)
14. [LLM prompts and schemas](#14-llm-prompts-and-schemas)
15. [Definition of done](#15-definition-of-done)
16. [Known pitfalls](#16-known-pitfalls)
17. [Progress log template](#17-progress-log-template)

---

## 0. How to work with this file

1. **Start of every session:** read `PROGRESS.md` (create it from section 17 if it doesn't exist). Find the first task that isn't `[x]`. That is the current task.
2. **One task at a time.** Do the task's steps, then run its **Verify** commands. Only mark a task `[x]` when every acceptance check passes.
3. **Checkpoints.** Every milestone ends with a 🛑 **CHECKPOINT**. At a checkpoint:
   - run the full checkpoint verification,
   - update `PROGRESS.md` with the results (numbers, not adjectives),
   - commit, then **stop and report to the human**. Don't start the next milestone until the human says to continue.
4. **Blocked?** If a task can't be finished after two honest attempts (for example an SDK API differs from what this file assumes), stop. Write the blocker in `PROGRESS.md` with the error output and your proposed fix, then ask the human.
5. **Never skip ahead.** Later phases depend on earlier contracts. Don't build Phase 3 code during Phase 2.
6. **Keep this file stable.** Don't edit `WORKFLOW.md` unless the human asks. Record deviations in `PROGRESS.md` under "Decisions & deviations".

---

## 1. Project summary

**What we build:** a TypeScript CLI named `explorer` (repo `ai-exploratory-tester`). It takes a web app's URL and does the following:

1. **Maps** the app: a Playwright crawler follows links, buttons, menus and SPA routes within the domain, depth and page limits.
2. **Checks** every page for broken links, 4xx/5xx responses, failed API calls, console errors, uncaught exceptions, slow loads and axe-core accessibility violations.
3. **Probes forms** with an LLM (Gemini by default, OpenAI as the alternative) that drives the browser through the **Playwright MCP server**, using realistic and edge-case inputs, and flags unexpected behaviour.
4. **Generates Playwright tests** for key flows (signup, login, search, add to cart, checkout) into a review folder.
5. **Reports** everything in a self-contained HTML report (site map, issues with screenshots and traces, generated tests) plus `results.json`. It runs in GitHub Actions.

**Targets:**

- **bug-zoo**, our own demo shop with 14 switchable seeded bugs and an answer key. We measure detection against it.
- **OWASP Juice Shop**, run locally in Docker.

**Success at the end:**

- ≥ 12/14 seeded bugs found, with ≤ 3 false positives.
- A default run takes ≤ 10 min and costs ≤ $0.50. A warm-cache re-run costs $0.
- At least 2 generated tests per demo app catch a real regression.
- The repo is public, CI is green, and the report is live on GitHub Pages.

---

## 2. Ground rules

### Safety and scope

- **Only run the crawler against `localhost`, bug-zoo or Juice Shop.** Never point it at a third-party site during development.
- The CLI must refuse non-localhost targets unless `--i-have-permission` is passed (NF-4).
- The destructive-action denylist is **on by default** (CR-5).
- Never offer `browser_run_code_unsafe`, or any MCP tool outside the allowlist (section 11, task 3.4), to the model.

### Secrets

- API keys are read **only** from env vars: `GEMINI_API_KEY` and `OPENAI_API_KEY`. Locally they come from `.env` via `dotenv`; in CI they come from GitHub secrets.
- `.env`, `.explorer-cache/`, `report/`, `test-results/` and `.auth/` must be in `.gitignore` from the first commit.
- Never log, cache, screenshot or trace a key. The cache key and cache file contents must not contain the API key.

### Quality

- TypeScript `strict: true`. No `any` unless commented with a reason. No `@ts-ignore`.
- Every module with logic gets Vitest unit tests. Pure functions need tests before they're used.
- `npm run lint && npm run typecheck && npm test` must pass before every commit.
- **Never disable, skip or weaken a test to make it pass.** Fix the code, or stop and report.
- Don't add dependencies beyond section 3.3 without writing the reason in `PROGRESS.md`.
- Don't change the core types in section 6 without recording why in `PROGRESS.md`. Every module depends on them.

### Git

- Branch per milestone: `m0-foundation`, `m1-crawler`, and so on. Merge to `main` only after the checkpoint is approved.
- Use small commits with Conventional Commit messages: `feat(crawler): discover menu items`, `fix(checks): ignore favicon 404`, `test(core): url normaliser cases`, `chore: ...`, `docs: ...`.
- `main` must always build and pass CI.

### Determinism

- Crawl order is deterministic (NF-6). Don't iterate over `Set`/`Map` in any way that depends on timing.
- LLM temperature is 0 for plan and judge, and 0.2 for the act loop.
- Tests for the tool itself must not call real LLM APIs. Use the fake provider (task 3.2).

---

## 3. Fixed design decisions

These are settled. Don't revisit them unless a task can't be completed otherwise. If that happens, record it in `PROGRESS.md`.

### 3.1 Summary

| Area | Decision |
|---|---|
| Runtime | Node.js ≥ 22 LTS, TypeScript strict, ES modules (`"type": "module"`), npm workspaces |
| Default LLM | Gemini `gemini-3.1-flash-lite` (free tier for dev) |
| Escalation model | `gemini-3.5-flash`, used for the judge step only, enabled with `--smart` |
| Alternative LLM | OpenAI, default model `gpt-6.1-terra`; the model ID is config, not code |
| LLM pattern | **Plan → Act → Replay → Judge.** The LLM plans inputs and judges outcomes. One agentic MCP session per form, for the realistic path only. The orchestrator replays edge cases with no model calls |
| Browser for LLM | `@playwright/mcp`, `--headless --isolated --browser chromium`, spawned over stdio |
| Agent framework | None. Write our own loop (~150 lines) using `@modelcontextprotocol/sdk` |
| Browser | Chromium only, viewport 1280×800 |
| Config | `explorer.config.ts` + `defineConfig()`, validated with zod. CLI flags override the file |
| Cache | Content-addressed JSON in `.explorer-cache/`, restored in CI via `actions/cache` |
| Report | Single `report/index.html` (inline CSS/JS, no framework) + `report/results.json` + `report/assets/` |
| Demo app | bug-zoo: Express + EJS, one vanilla-JS SPA area, `BUGS` env switches |
| Generated tests | `generated-tests/pending/`. The human promotes them to `tests/regression/` |

### 3.2 Model pricing (read 8 Dec 2026; recheck at task 3.1)

| Model | Role | $/1M in | $/1M out | Free tier |
|---|---|---|---|---|
| `gemini-3.1-flash-lite` | default | 0.25 | 1.50 | yes |
| `gemini-3.5-flash` | `--smart` judge | 1.50 | 9.00 | yes |
| `gpt-6.1-terra` | OpenAI default | 0.50 | 2.50 | no |
| `gpt-6-luna` | OpenAI cheapest | 0.05 | 0.25 | no |

Store these prices in `src/llm/pricing.ts` so the report can show the estimated cost.

### 3.3 Dependencies (latest at time of writing; pin exact versions via the lockfile)

Runtime: `playwright` / `@playwright/test` (~1.65), `@axe-core/playwright` (~4.14), `@playwright/mcp` (~0.0.86, **pin exactly**), `@modelcontextprotocol/sdk` (~1.32), `@google/genai` (~3.x), `openai` (~7.x), `zod` (~4.x), `commander` (~15.x), `dotenv`, `picocolors`.

Dev: `typescript`, `tsx`, `vitest`, `eslint`, `typescript-eslint`, `prettier`, `@types/node`.

bug-zoo: `express`, `ejs`.

> If an SDK's API differs from the snippets in this file, follow the SDK's current docs and note the difference in `PROGRESS.md`. The snippets show intent, not exact signatures.

---

## 4. Repository layout

Build towards this tree. Create files only when their task comes up.

```
ai-exploratory-tester/
├── WORKFLOW.md                    # this file
├── PROGRESS.md                    # progress log (section 17)
├── README.md
├── package.json                   # workspaces: [".", "bug-zoo"]
├── tsconfig.json
├── eslint.config.js
├── .prettierrc
├── .gitignore
├── .env.example
├── explorer.config.ts             # example config targeting bug-zoo
├── src/
│   ├── cli.ts                     # commander entry → bin "explorer"
│   ├── index.ts                   # public exports: defineConfig, types
│   ├── run.ts                     # orchestrator
│   ├── core/
│   │   ├── types.ts               # section 6
│   │   ├── url.ts                 # normalise, sameScope, patternOf
│   │   ├── hash.ts                # sha256 helpers
│   │   ├── logger.ts
│   │   ├── budget.ts              # time / page / call budgets
│   │   └── errors.ts              # typed errors
│   ├── config/
│   │   ├── schema.ts              # zod schema + defaults
│   │   ├── define.ts              # defineConfig()
│   │   └── load.ts                # load file, merge CLI flags
│   ├── crawler/
│   │   ├── crawler.ts             # BFS loop
│   │   ├── queue.ts               # deterministic queue + dedupe
│   │   ├── discover.ts            # candidate elements
│   │   ├── denylist.ts
│   │   └── spa.ts                 # SPA route + state identity
│   ├── checks/
│   │   ├── attach.ts              # per-page listeners
│   │   ├── links.ts               # CHK-1
│   │   ├── network.ts             # CHK-2
│   │   ├── console.ts             # CHK-3
│   │   ├── timing.ts              # CHK-4
│   │   ├── a11y.ts                # CHK-5
│   │   ├── evidence.ts            # screenshot + trace (CHK-6)
│   │   └── index.ts               # runChecks()
│   ├── store/
│   │   ├── store.ts               # in-memory run store
│   │   ├── group.ts               # CHK-7 grouping
│   │   └── severity.ts
│   ├── report/
│   │   ├── build.ts               # results.json → index.html
│   │   ├── template.ts
│   │   └── client.js              # filters + tree (inlined)
│   ├── llm/
│   │   ├── provider.ts            # LlmProvider interface
│   │   ├── gemini.ts
│   │   ├── openai.ts
│   │   ├── fake.ts                # scripted provider for tests
│   │   ├── cache.ts
│   │   ├── retry.ts
│   │   ├── pricing.ts
│   │   ├── meter.ts               # calls, tokens, cost
│   │   └── index.ts               # buildLlm(): cached(retry(metered(provider)))
│   ├── agent/
│   │   ├── forms.ts               # form detection (AI-1)
│   │   ├── probe.ts               # per-form pipeline
│   │   ├── mcp.ts                 # MCP client + allowlist
│   │   ├── tools.ts               # MCP tool schema → provider tool defs
│   │   ├── plan.ts
│   │   ├── act.ts                 # agentic loop
│   │   ├── replay.ts              # edge-case replay, no LLM
│   │   ├── judge.ts
│   │   ├── evidence.ts            # network/console via MCP
│   │   └── prompts/
│   │       ├── plan.v1.md
│   │       ├── act.v1.md
│   │       └── judge.v1.md
│   └── flows/
│       ├── label.ts               # GEN-1
│       ├── codegen.ts             # action log → .spec.ts (GEN-2)
│       ├── verify.ts              # run once, keep if green (GEN-3)
│       └── index.ts               # generateFlows()
├── test/                          # vitest unit + integration tests
│   ├── unit/...
│   └── integration/...
├── generated-tests/
│   ├── playwright.config.ts
│   └── pending/                   # output, gitignored except .gitkeep
├── tests/regression/              # human-promoted tests
├── scripts/
│   └── score.ts                   # results.json vs bugs.json
├── bug-zoo/
│   ├── package.json
│   ├── server.js
│   ├── bugs.js                    # switch helpers
│   ├── bugs.json                  # answer key
│   ├── views/*.ejs
│   └── public/                    # css, spa.js, images
└── .github/workflows/
    ├── ci.yml                     # lint, typecheck, unit tests
    ├── explore.yml                # full run on bug-zoo + Pages deploy
    └── juice-shop.yml             # manual run against Juice Shop
```

### npm scripts (root `package.json`)

| Script | Command |
|---|---|
| `dev` | `tsx src/cli.ts` |
| `build` | `tsc -p tsconfig.json` |
| `typecheck` | `tsc --noEmit` |
| `lint` | `eslint . && prettier --check .` |
| `format` | `prettier --write .` |
| `test` | `vitest run` |
| `test:int` | `vitest run test/integration` |
| `zoo` | `npm --workspace bug-zoo start` |
| `score` | `tsx scripts/score.ts report/results.json bug-zoo/bugs.json` |
| `explore:zoo` | `tsx src/cli.ts http://localhost:3000` |

---

## 5. Engineering conventions

- **Module boundaries:** dependencies only flow `cli → run → feature modules → core`. `crawler/`, `checks/`, `store/` and `report/` must **never** import from `llm/`, `agent/` or `flows/`. The tool must work with `--no-forms`.
- **Pure functions first.** URL normalisation, grouping, severity, cache keys, codegen and scoring are pure and unit-tested.
- **Errors:** never let one page, form or LLM error crash the run (NF-5). Catch it at the page or form boundary and record it as an `Issue` (`page-exception` or `llm-error`) with the error message.
- **Logging:** use `core/logger.ts` with the levels `debug` / `info` / `warn` / `error`. `--verbose` enables debug. One `info` line per page visited, in the form `[12/50] d2 /products/3 (200, 812ms, 2 issues)`.
- **IDs:** `PageRecord.id = sha256(normalisedUrl + '|' + (spaStateKey ?? '')).slice(0, 12)`. Issue IDs follow the same idea, built from `type + pageId + fingerprint`.
- **Paths:** all output goes under `config.report.outDir` (default `report/`). Use `path.join`, never string concatenation.
- **Time:** use `performance.now()` for durations and ISO strings for timestamps.
- **Comments:** explain *why*, not *what*. Every exported function gets a one-line JSDoc.

---

## 6. Core types and contracts

Write these in `src/core/types.ts` during task 1.3. They're the contract between all modules.

```ts
export type IssueType =
  | 'broken-link' | 'http-error' | 'api-failure' | 'console-error'
  | 'page-exception' | 'slow-page' | 'a11y' | 'form-unexpected' | 'llm-error';

export type Severity = 'critical' | 'major' | 'minor';

export type ReachKind = 'start' | 'link' | 'button' | 'menu' | 'tab' | 'spa';

export interface PageRecord {
  id: string;
  url: string;              // normalised
  pattern: string;          // e.g. /products/:id
  title: string;
  depth: number;
  parentId?: string;
  reachedBy: { kind: ReachKind; label: string };
  status: number;
  loadMs: number;
  formIds: string[];
  issueIds: string[];
  screenshot?: string;      // relative to report dir
  trace?: string;
}

export interface Issue {
  id: string;
  type: IssueType;
  severity: Severity;
  pageId: string;
  title: string;            // short, human readable
  message: string;
  evidence: Record<string, unknown>; // status, method, url, stack, axe rule, llm reason...
  fingerprint: string;      // used for grouping (CHK-7)
  occurrences: number;
  pageIds: string[];        // all pages where the grouped issue occurs
  screenshot?: string;
  trace?: string;
  bugHint?: string;         // optional: rule id / url pattern, used by score script
}

export interface FormField { label: string; role: string; name?: string; required: boolean; type?: string }

export interface FormRecord {
  id: string;               // hash of page pattern + sorted field labels
  pageId: string;
  url: string;
  purpose?: string;         // from plan step
  fields: FormField[];
  plan?: FormPlan;
  actionLog: McpCall[];
  results: FormResult[];
}

export interface InputSet { name: string; kind: 'realistic' | 'edge'; values: Record<string, string> }
export interface FormPlan { purpose: string; flow?: FlowKind; sets: InputSet[] }

export interface McpCall { tool: string; args: Record<string, unknown>; ok: boolean; summary: string; ms: number }

export interface FormResult {
  set: string;
  verdict: 'expected' | 'unexpected' | 'error';
  reason: string;
  evidence: { status?: number; url?: string; consoleErrors: string[]; failedRequests: string[]; snapshotExcerpt?: string };
}

export type FlowKind = 'signup' | 'login' | 'search' | 'add-to-cart' | 'checkout';

export interface Flow { kind: FlowKind; formIds: string[]; startUrl: string; testFile?: string; verified: boolean; failReason?: string }

export interface LlmUsage { calls: number; cacheHits: number; inputTokens: number; outputTokens: number; estCostUsd: number }

export interface RunResult {
  version: 1;
  startedAt: string;
  finishedAt: string;
  baseURL: string;
  configSummary: Record<string, unknown>; // no secrets
  pages: PageRecord[];
  issues: Issue[];
  forms: FormRecord[];
  flows: Flow[];
  llm: LlmUsage;
  stopReason: 'done' | 'max-pages' | 'max-time' | 'max-llm-calls';
}
```

**LLM provider contract** (`src/llm/provider.ts`):

```ts
export interface ToolDef { name: string; description: string; parameters: JSONSchema }
export interface ToolCall { id: string; name: string; args: Record<string, unknown> }
export type Msg =
  | { role: 'user' | 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

export interface ChatRequest {
  purpose: 'plan' | 'act' | 'judge';
  promptVersion: string;          // e.g. 'plan.v1'
  system: string;
  messages: Msg[];
  tools?: ToolDef[];
  jsonSchema?: JSONSchema;        // from z.toJSONSchema(zodSchema)
  temperature?: number;
}
export interface ChatReply { text?: string; toolCalls?: ToolCall[]; usage: { input: number; output: number } }

export interface LlmProvider {
  readonly name: 'gemini' | 'openai' | 'fake';
  readonly model: string;
  chat(req: ChatRequest): Promise<ChatReply>;
}
```

---

## 7. Configuration

`src/config/schema.ts` defines this zod schema with these defaults. `explorer.config.ts` at the repo root is the example for bug-zoo.

```ts
import { defineConfig } from './src/index.js';

export default defineConfig({
  baseURL: 'http://localhost:3000',
  scope: {
    allowedDomains: ['localhost'],
    include: ['^/'],
    exclude: ['^/admin', 'logout'],
    maxDepth: 3,
    maxPages: 50,
    maxPerPattern: 5,
    maxRunMinutes: 10,
  },
  auth: { storageState: undefined },
  safety: { denylist: ['delete', 'remove', 'log ?out', 'sign ?out', 'pay now', 'cancel', 'unsubscribe'] },
  checks: { slowPageMs: 3000, axeTags: ['wcag2a', 'wcag2aa', 'wcag21aa'], ignoreConsole: ['favicon.ico'] },
  llm: {
    provider: 'gemini',
    model: 'gemini-3.1-flash-lite',
    smartJudgeModel: 'gemini-3.5-flash',
    temperature: 0,
    maxLlmCalls: 150,
    maxAgentSteps: 15,
    maxFormSets: 7,
    cacheDir: '.explorer-cache',
  },
  forms: { enabled: true, maxForms: 10 },
  tests: { enabled: true, outDir: 'generated-tests/pending', flows: ['signup', 'login', 'search', 'add-to-cart', 'checkout'] },
  report: { outDir: 'report', failOn: 'critical' },
});
```

**CLI flags** (`src/cli.ts`, commander):

```
explorer <url> [options]
  -c, --config <path>         config file (default: ./explorer.config.ts if present)
  --depth <n>                 scope.maxDepth
  --max-pages <n>             scope.maxPages
  --max-minutes <n>           scope.maxRunMinutes
  --provider <gemini|openai>  llm.provider
  --model <id>                llm.model
  --smart                     use llm.smartJudgeModel for judge
  --no-forms                  skip LLM form probing (zero LLM calls)
  --no-tests                  skip test generation
  --no-cache                  bypass LLM cache
  --storage-state <path>      auth.storageState
  --out <dir>                 report.outDir
  --fail-on <severity|none>   exit 1 if issues at/above severity (CI-2)
  --i-have-permission         allow non-localhost targets
  --verbose
explorer report <results.json>  rebuild HTML from results.json
```

**Exit codes:** `0` means the run finished with no issues at or above `failOn`. `1` means issues were found at or above `failOn`. `2` means a config or usage error. `3` means a fatal internal error.

**Env (`.env.example`):**

```
GEMINI_API_KEY=
OPENAI_API_KEY=
```

---

## 8. Module specifications

The system is split into **12 modules**. Each one has a single responsibility, a small public API and its own tests. This section is the reference for *what* each module does and *how* it is built inside. Sections 9–12 say *when* each part is built. When a task builds a module, read that module's spec here first.

### 8.0 Module map

```mermaid
flowchart LR
  CLI[cli] --> RUN[orchestrator]
  RUN --> CR[crawler]
  RUN --> CH[checks]
  RUN --> ST[store]
  RUN --> RP[report]
  RUN --> AG[agent]
  RUN --> FL[flows]
  AG --> LLM[llm]
  AG --> MCP[(Playwright MCP server)]
  FL --> AG
  CR & CH & ST & RP & LLM & AG & FL --> CORE[core]
  CLI --> CFG[config]
  RUN --> CFG
  ZOO[bug-zoo] -. target .- CR
```

| # | Module | Path | One-line responsibility | Built in | Requirements |
|---|---|---|---|---|---|
| M-01 | core | `src/core/` | Shared types, URL rules, hashing, logging, budgets | 1.2, 1.3 | NF-6, NF-8 |
| M-02 | config | `src/config/` | Load, validate and merge configuration | 1.4 | CR-1 |
| M-03 | cli | `src/cli.ts` | Command-line entry, safety gate, exit codes | 1.5, 2.12 | CR-1, NF-4, CI-2 |
| M-04 | orchestrator | `src/run.ts` | Runs the pipeline end to end within budgets | 2.5, 2.12, 3.9 | NF-1, NF-5 |
| M-05 | crawler | `src/crawler/` | Explores the app and builds the site map | 2.1–2.5 | CR-2–CR-8 |
| M-06 | checks | `src/checks/` | Detects page-level problems and captures evidence | 2.6–2.8 | CHK-1–CHK-6 |
| M-07 | store | `src/store/` | Holds run data, groups issues, writes `results.json` | 2.9 | CHK-7, REP-3 |
| M-08 | report | `src/report/` | Turns `results.json` into the HTML report | 2.11 | REP-1, REP-2 |
| M-09 | llm | `src/llm/` | Provider-neutral model access with cache, retries, metering | 3.1, 3.2 | AI-6, AI-7, NF-2, NF-3 |
| M-10 | agent | `src/agent/` | Form probing through Playwright MCP: plan, act, replay, judge | 3.3–3.9 | AI-1–AI-5 |
| M-11 | flows | `src/flows/` | Labels flows and turns action logs into verified tests | 3.11–3.14 | GEN-1–GEN-3 |
| M-12 | bug-zoo | `bug-zoo/` | Demo target app with switchable seeded bugs and an answer key | 1.6, 3.0 | Evaluation |

Supporting scripts (`scripts/score.ts`, `scripts/llm-smoke.ts`, `scripts/regression-proof.ts`) are not modules. They're measuring tools that read module outputs.

**Dependency rules (enforced by review and an ESLint `no-restricted-imports` rule):**

- `core` imports nothing from the project.
- `crawler`, `checks`, `store` and `report` import only `core` (and `config` types).
- `llm` imports only `core` and `config` types.
- `agent` imports `llm` and `core`. `flows` imports `agent` types and `core`.
- Only `run.ts` imports feature modules. Only `cli.ts` imports `run.ts`.

---

### M-01 · core

**Purpose:** the shared vocabulary of the project. Every other module speaks in these types and uses these helpers, so they must be stable, pure and heavily tested.

**Files and public API**

| File | Exports | Notes |
|---|---|---|
| `types.ts` | All types from section 6 | Types only, no runtime code |
| `url.ts` | `normalise(url, base): string` · `inScope(url, scope): boolean` · `patternOf(url): string` · `pathOf(url): string` | Pure |
| `hash.ts` | `sha256(s): string` · `shortHash(s, n = 12): string` | Node `crypto` |
| `logger.ts` | `createLogger({ verbose }): Logger` with `debug/info/warn/error`, `child(prefix)` | Writes to stderr, uses `picocolors` |
| `budget.ts` | `class Budget { tickPage(); tickLlm(); exhausted(): StopReason \| null; remainingMs() }` | Holds `maxPages`, deadline, `maxLlmCalls` |
| `errors.ts` | `BudgetExceeded`, `ConfigError`, `McpError`, `LlmError` | Typed errors with `code` |

**Design details**

- `normalise` steps, in order: resolve against the base → `URL` object → lowercase the host → drop the hash → delete params matching `/^utm_/`, `fbclid` and `gclid` → sort the remaining params by key → remove the default port → strip the trailing `/` unless the path is `/`. It returns `href`.
- `inScope` returns `true` only if the host is in `allowedDomains`, the protocol is `http:` or `https:`, the path matches at least one `include` regex, and the path matches no `exclude` regex. Compile the regexes once, when the config loads.
- `patternOf` replaces path segments that are all digits, UUIDs, or ≥ 16 hex characters with `:id`. Query strings are dropped from the pattern.
- `Budget.exhausted()` checks in a fixed order (time → pages → LLM calls) so the stop reason is deterministic.

**Tests:** ≥ 20 cases for `url.ts` (relative links, fragments, tracking params, param order, trailing slashes, IDNs, mailto/tel/javascript links rejected), plus hash stability and the budget ordering.

---

### M-02 · config

**Purpose:** a single source of truth for every option. Configuration errors should fail fast, with messages a human can act on.

**Files and public API**

| File | Exports |
|---|---|
| `schema.ts` | `ConfigSchema` (zod) with all defaults from section 7 · `type ExplorerConfig = z.infer<typeof ConfigSchema>` |
| `define.ts` | `defineConfig(c: z.input<typeof ConfigSchema>): typeof c`, an identity function for editor autocomplete |
| `load.ts` | `loadConfig({ url, configPath?, flags }): Promise<ResolvedConfig>` |

**Design details**

- Precedence, lowest to highest: schema defaults → config file → CLI flags → the positional `<url>` (which sets `baseURL` and, if `allowedDomains` is empty, adds its host).
- The `.ts` config file is loaded with dynamic `import()` under `tsx`. In the built `dist`, the user passes a `.js` or `.mjs` config, or we use `tsx`'s `register` API. Record the approach chosen in `PROGRESS.md`.
- `ResolvedConfig` adds derived fields: compiled regexes (`includeRe`, `excludeRe`, `denyRe`), an absolute `report.outDir`, and `apiKeyPresent: boolean` (never the key itself).
- On validation failure, throw `ConfigError` with each issue formatted as `llm.maxLlmCalls: Expected number, received string`. The CLI prints these and exits with code 2.
- `summariseConfig(cfg)` returns a secrets-free object for `RunResult.configSummary`.

**Tests:** defaults applied · file overrides defaults · flags override file · bad regex rejected · unknown provider rejected · summary contains no key.

---

### M-03 · cli

**Purpose:** a thin shell around the orchestrator. It parses the arguments, applies the safety gate, calls `run()` and maps the outcome to an exit code. No business logic lives here.

**Public surface:** the `explorer` binary with the commands and flags in section 7.

**Design details**

- Commands: the default command `explorer <url>` runs `run()`. `explorer report <results.json>` calls `buildReport()` only.
- **Safety gate (NF-4):** if the target's host isn't `localhost`, `127.0.0.1` or `::1`, and `--i-have-permission` isn't set, print a clear refusal and exit 2.
- Loads `.env` with `dotenv` before the config, so keys are available.
- If `forms.enabled` is true but the selected provider's key is missing, print a warning and continue as if `--no-forms` were set. Don't fail. This keeps fork PRs and quick demos working.
- Exit codes are as listed in section 7. Catch every error at the top level and print the stack only with `--verbose`.

**Tests:** argument parsing (flags map onto config keys), the safety gate, and the exit-code mapping, using a stubbed `run()`.

---

### M-04 · orchestrator

**Purpose:** owns the order of the pipeline, the shared browser lifetime, the budgets and fault isolation. It's the only module that knows about all the others.

**Public API:** `run(config: ResolvedConfig, log: Logger): Promise<RunResult>`

**Pipeline**

```
1. init      → Budget, Store, Meter, output dirs (clean report/assets)
2. crawl     → crawler.crawl(config, { onPage: checks.attach + checks.run, onForm: store.addForm })
3. forms     → if forms.enabled: agent.probeForms(store.forms, …)   [Phase 3]
4. flows     → if tests.enabled: flows.generate(store, …)           [Phase 3]
5. persist   → store.toResult() → report/results.json
6. report    → report.build(results.json)
7. summary   → console summary + exit status by failOn
```

**Design details**

- **Fault isolation (NF-5):** each page visit, each form and each flow is wrapped in `try/catch`. A failure becomes an `Issue` (`page-exception` for crawler or check failures, `llm-error` for agent failures, with the error message in the evidence), and the loop continues.
- **Budget:** checked before every page, every form and every LLM call. When the budget is exhausted, finish the current unit, skip the rest, set `stopReason`, and still write the results and the report.
- **Time split:** when forms are enabled, stop the crawl at 60% of `maxRunMinutes`, leaving 40% for forms and flows. This keeps the 10-minute budget realistic.
- **Resource cleanup:** browser, MCP child process and temp folders are closed in `finally` blocks. `SIGINT` triggers the same cleanup and writes partial results.

**Tests:** an integration test with bug-zoo and the fake LLM (Phase 3). A unit test with stubbed modules checks the order, fault isolation and stop reasons.

---

### M-05 · crawler

**Purpose:** explore the app the way a curious user would, within strict limits, and record how every page was reached.

**Files and public API**

| File | Exports |
|---|---|
| `queue.ts` | `class CrawlQueue { push(item): boolean; next(): Item \| undefined; size; seen(key): boolean }` |
| `discover.ts` | `discover(page, cfg): Promise<Candidate[]>` where `Candidate = { kind: ReachKind; label: string; href?: string; locator: Locator }` |
| `denylist.ts` | `isDenied(candidate, denyRe): boolean` |
| `spa.ts` | `trackSpa(page): SpaTracker` with `changes(): string[]` · `stateKey(page): Promise<string>` |
| `crawler.ts` | `crawl(cfg, hooks: { onPage, onForm }, budget, log): Promise<PageRecord[]>` |

**Algorithm**

```
queue.push({ url: baseURL, depth: 0, reachedBy: { kind: 'start', label: 'start' } })
while (item = queue.next()) and budget ok:
    ctx  = browser.newContext({ storageState?, viewport 1280×800 })
    page = ctx.newPage(); hooks.onPage.before(page)        // checks attach listeners + tracing
    resp = page.goto(item.url, waitUntil 'load'); waitForNetworkIdle(≤5s)
    record = PageRecord{ status, title, loadMs, depth, parentId, reachedBy, pattern }
    forms  = detectForms(page) → hooks.onForm(...)          // Phase 3 consumer
    if item.depth < maxDepth:
        cands = discover(page) minus denylisted
        links → queue.push(depth+1, kind 'link')
        for each non-link cand (≤ 20, label order):
            urlBefore = page.url(); click (or hover if aria-haspopup); settle(≤2s)
            if page.url() != urlBefore: queue.push(new url, kind by cand.kind or 'spa'); restore()
            else: newly visible in-scope links → queue.push(kind 'menu' | 'button' | 'tab')
    hooks.onPage.after(page, record)                        // checks run + evidence
    ctx.close()
```

**Design details**

- **Dedupe key:** `normalise(url)` + `'|' + spaStateKey` when the page was reached through an SPA change. Otherwise the URL alone.
- **Per-pattern cap:** `maxPerPattern` (default 5) visits per `patternOf(url)`. The first five product pages are visited, and the rest are recorded as "skipped (pattern cap)" in debug logs only.
- **`restore()`:** `goBack()`. If the URL doesn't match `urlBefore` within 2 s, `goto(urlBefore)`.
- **Click safety:** a candidate is denied if its accessible name, inner text, `href` or `formaction` matches `denyRe`, or if it's a submit button inside a form. Forms belong to the agent, never the crawler.
- **New tabs and popups:** close them immediately. If their URL is in scope, enqueue it.
- **Dialogs:** auto-dismiss `alert`/`confirm`/`beforeunload` (`page.on('dialog', d => d.dismiss())`) and log them.
- **robots.txt (CR-8):** fetch it once for non-localhost targets and honour `Disallow` for `*`.
- **`currentAction`:** before each interaction, set `page.__explorerAction = '<kind>: <label>'` (via a `WeakMap`, not a property on `page`) so the checks can attribute API failures to the action that caused them.

**Tests:** unit tests for the queue (dedupe, limits, order) and the denylist. The integration test (task 2.5) checks coverage, limits and that the "Delete account" click count stays at 0.

---

### M-06 · checks

**Purpose:** turn raw browser events into well-classified issues with evidence a developer can act on.

**Files and public API**

| File | Exports |
|---|---|
| `attach.ts` | `attach(page): PageEvents`, a buffer of `responses`, `failedRequests`, `consoleMessages`, `pageErrors`, plus `actionAt(event)` |
| `links.ts` | `checkDocument(record, events)`, `checkOutboundLinks(page, uncrawled, cfg): Promise<Issue[]>` |
| `network.ts` | `checkApi(record, events): Issue[]` |
| `console.ts` | `checkConsole(record, events, ignore): Issue[]` |
| `timing.ts` | `checkTiming(record, navTiming, slowPageMs): Issue[]` |
| `a11y.ts` | `checkA11y(page, record, tags): Promise<Issue[]>` |
| `evidence.ts` | `startEvidence(ctx)`, `finishEvidence(ctx, page, record, hasIssues, outDir)` |
| `index.ts` | `runChecks(page, record, events, cfg): Promise<Issue[]>`, which calls all the above |

**Classification rules**

| Event | Condition | Issue type | Severity |
|---|---|---|---|
| Document response | status ≥ 500 | `http-error` | critical |
| Document response | 400 ≤ status < 500 | `http-error` | major |
| Link HEAD/GET (uncrawled or off-scope) | status ≥ 400 or network error | `broken-link` | major |
| fetch/xhr response | status ≥ 400 | `api-failure` | major (critical if ≥ 500 and triggered by the page load itself) |
| `requestfailed` (fetch/xhr) | any, except `net::ERR_ABORTED` on navigation | `api-failure` | major |
| `pageerror` | any | `page-exception` | critical |
| `console` | type `error`, not ignored | `console-error` | minor |
| Load timing | `loadMs > slowPageMs` | `slow-page` | minor |
| axe violation | impact critical/serious | `a11y` | major |
| axe violation | impact moderate/minor | `a11y` | minor |

**Design details**

- Listeners are attached **before** `goto`, so load-time errors are caught.
- `loadMs` = `performance.timing` `loadEventEnd − navigationStart`, falling back to wall-clock time around `goto`.
- Outbound link checks: dedupe across the whole run (each URL is checked once), concurrency 4, 5 s timeout, using `HEAD` first and `GET` if the server returns 405.
- axe evidence: `ruleId`, `impact`, `help`, `helpUrl`, `nodes` (count), `targets` (first 3 CSS selectors).
- Every issue gets a `fingerprint`: `type` + the message normalised (numbers → `#`, hex/uuid → `:id`, query strings dropped) + `ruleId` or `urlPattern` where relevant.
- **Evidence (CHK-6):** `context.tracing.start({ screenshots: true, snapshots: true })` at context creation. If the page has issues: `page.screenshot({ fullPage: true, path })` and `tracing.stop({ path })`. Otherwise `tracing.stop()` without a path. Paths are relative (`assets/<pageId>.png|zip`).

**Tests:** each check is a pure function over a recorded `PageEvents` fixture (JSON in `test/fixtures/`). The a11y check is covered by the bug-zoo integration run.

---

### M-07 · store

**Purpose:** the single in-memory source of truth during a run, and the writer of `results.json`, the contract between the run and the report.

**Public API**

```ts
class RunStore {
  addPage(p: PageRecord): void;
  addIssues(pageId: string, issues: Issue[]): void;   // grouping happens here
  addForm(f: FormRecord): boolean;                    // false if duplicate
  updateForm(id: string, patch: Partial<FormRecord>): void;
  addFlow(f: Flow): void;
  get pages(): readonly PageRecord[]; get forms(): readonly FormRecord[];
  toResult(meta): RunResult;
}
function writeResults(r: RunResult, outDir: string): Promise<string>;
```

**Design details**

- **Grouping (CHK-7):** on `addIssues`, if an issue with the same `fingerprint` exists, increment `occurrences`, append the `pageId` to `pageIds` (unique) and keep the first screenshot and trace. Otherwise insert it with `occurrences = 1`.
- **Ordering in `toResult`:** pages in visit order. Issues sorted by severity (critical → minor), then occurrences (descending), then title, so the report's default view is "worst first".
- `results.json` is pretty-printed with 2-space indentation and `version: 1`. Any field change bumps the version and must be handled in `report`.

**Tests:** grouping merges correctly, ordering is stable, and a round trip through `writeResults` and `JSON.parse` preserves the data.

---

### M-08 · report

**Purpose:** a report someone can open offline and understand within 30 seconds: what's broken, where, and how to see it.

**Public API:** `buildReport(resultsPath: string, outDir: string): Promise<string>` returns the HTML path.

**Layout**

| Section | Content | Interactions |
|---|---|---|
| Header | Base URL, date, duration, pages, stop reason, LLM calls / cache hits / est. cost | — |
| Summary | Cards: total issues, by severity, by type | Click a card to filter the table |
| Site map | Tree by `parentId`. Each node shows the path, status pill, issue badge and reach kind icon | Expand/collapse, click to filter by page |
| Issues | Table: severity, type, title, pages, occurrences | Filter by severity, type and text. Click a row to expand it |
| Issue detail | Message, evidence (pretty JSON), screenshot thumbnail (lightbox), trace command with copy button, all affected pages | — |
| Forms | Per form: purpose, flow, each input set with verdict pill and reason | Expand per form |
| Generated tests | Flow, file, verified ✓/✗, fail reason, code preview (`<pre>`) | Copy code |

**Design details**

- `template.ts` exports `renderReport(result): string`, built with template literals. All dynamic text goes through `esc()` (escaping `& < > " '`). **Never** inject unescaped page or LLM text.
- `client.js` (≤ 250 lines, vanilla JS) is inlined in a `<script>`. The data is inlined as `<script type="application/json" id="data">`, escaped for `</script>`.
- CSS is inlined, with a light theme, system font stack, and readable widths at 1280 px and 390 px.
- Images and traces are referenced relatively (`assets/...`), so the whole `report/` folder can be zipped or deployed to Pages.

**Tests:** `renderReport` with a fixture `RunResult` containing `<script>` in a title produces escaped output. Snapshot test of the summary section.

---

### M-09 · llm

**Purpose:** make model calls cheap, safe and provider-neutral. Nothing outside this module knows which SDK is used.

**Files and public API**

| File | Exports |
|---|---|
| `provider.ts` | `LlmProvider`, `ChatRequest`, `ChatReply`, `Msg`, `ToolDef`, `ToolCall` (section 6) · `createProvider(cfg): LlmProvider` |
| `gemini.ts` | `class GeminiProvider implements LlmProvider` |
| `openai.ts` | `class OpenAIProvider implements LlmProvider` |
| `fake.ts` | `class FakeProvider` with `enqueue(purpose, reply)` and `calls` (for assertions) |
| `cache.ts` | `class DiskCache { get(key); set(key, reply) }` · `cacheKey(provider, model, req): string` |
| `retry.ts` | `withRetry(fn, { tries: 3, maxWaitMs: 20000 })` |
| `meter.ts` | `class Meter { record(usage, model, cached); usage(): LlmUsage; assertBudget() }` |
| `pricing.ts` | `PRICES: Record<modelId, { in: number; out: number }>` (USD per 1M tokens) |
| `index.ts` | `buildLlm(cfg, meter, cache): LlmProvider`, which wraps the real provider as `cached(retry(metered(provider)))` |

**Call path**

```
agent → buildLlm().chat(req)
      → meter.assertBudget()            (throws BudgetExceeded)
      → cache.get(key) ── hit ──→ meter.record(cached=true) → reply
                       └─ miss → withRetry(provider.chat) → cache.set → meter.record → reply
```

**Design details**

- **Message mapping:** our `Msg` is the neutral format. Gemini maps to `contents` with `role: 'user' | 'model'` and `functionCall`/`functionResponse` parts. OpenAI maps to its tool-calling message format. Keep the mapping code in one function per adapter, with unit tests using recorded SDK payloads.
- **Structured output:** when `req.jsonSchema` is set, use the provider's JSON schema mode and parse `text` as JSON. Validation against zod happens in `agent`, not here.
- **Model choice:** `req.purpose === 'judge'` and `--smart` → `smartJudgeModel`. Otherwise `model`.
- **Cache key** (AI-7): `sha256` of the canonical JSON of `{ provider, model, promptVersion, system, messages, toolNames (sorted), jsonSchema, temperature }`. The API key and timestamps are never included. Files are sharded by the first 2 hex characters.
- **Retry:** on HTTP 429, 500, 502, 503 and 504, and on network errors. Backoff `min(maxWait, 1000 × 2^n) + jitter(0–250 ms)`. Respect the `Retry-After` header if present.
- **Metering:** cost = `in/1e6 × price.in + out/1e6 × price.out`. Cached calls cost 0 and count as `cacheHits`.
- **Redaction:** errors thrown upward contain the status and message, never request headers.

**Tests:** cache hit and miss, key stability, no secrets in the key; retry with a fake failing function; metering math; adapter mapping with recorded payloads. No network calls in tests.

---

### M-10 · agent

**Purpose:** the "AI-assisted" part of the project. It uses an LLM connected to a real browser through the Playwright MCP server to exercise forms with realistic and edge-case inputs, and flags unexpected behaviour with evidence.

**Files and public API**

| File | Exports |
|---|---|
| `forms.ts` | `detectForms(page, pageRecord): Promise<FormRecord[]>` (called by the crawler hook) |
| `mcp.ts` | `class McpBrowser { start(cfg); tools(); call(name, args, log?): Promise<McpResult>; close() }` |
| `tools.ts` | `toToolDefs(mcpTools, allow: string[]): ToolDef[]` · `MODEL_TOOLS`, `ORCHESTRATOR_TOOLS` |
| `plan.ts` | `planForm(form, mcp, llm): Promise<FormPlan>` |
| `act.ts` | `actForm(form, set, mcp, llm, cfg): Promise<{ log: McpCall[]; done: string }>` |
| `replay.ts` | `replayForm(form, template: McpCall[], set, mcp): Promise<McpCall[]>` |
| `evidence.ts` | `collectEvidence(mcp, since): Promise<FormResult['evidence']>` |
| `judge.ts` | `judgeResult(form, set, evidence, llm, smart): Promise<FormResult>` |
| `probe.ts` | `probeForms(store, mcp, llm, cfg, budget, log)`, the per-form pipeline below |
| `prompts/*.v1.md` | Prompt texts (section 14) |

**Per-form pipeline**

```
for form in store.forms (priority order, ≤ maxForms):
   plan    = planForm(form)                         // 1 LLM call (cached)
   realistic = plan.sets.find(kind === 'realistic')
   { log } = actForm(form, realistic)               // agentic loop, ≤ maxAgentSteps LLM calls
   ev      = collectEvidence(); results.push(judgeResult(realistic, ev))   // 1 LLM call
   for edge in plan.sets.filter(kind === 'edge'):
        replayForm(form, log, edge)                 // 0 LLM calls
        ev = collectEvidence(); results.push(judgeResult(edge, ev))        // 1 LLM call
   store.updateForm(form.id, { plan, actionLog: log, results })
   unexpected results → store.addIssues(form.pageId, [...])
```

**Design details**

- **Form detection (AI-1):** each `<form>`, plus groups of ≥ 2 inputs that share a submit button outside a form. Fields come from `getByRole` plus accessible names. Skip search boxes with a single field unless the flow list includes `search`. Priority: signup > checkout > login > add-to-cart > contact > other.
- **MCP lifecycle:** one MCP server per run, started lazily before the first form. Reset between sets by `browser_navigate` to the form URL. If the server crashes, restart it once. If it crashes again, mark the remaining forms as `llm-error` and continue.
- **Tool exposure:** `MODEL_TOOLS` = navigate, snapshot, click, type, fill_form, select_option, press_key, wait_for. `ORCHESTRATOR_TOOLS` = network_requests, console_messages, take_screenshot. Anything else is never exposed.
- **Snapshot trimming:** keep the subtree around the form (find the `form` role or the first field's label, then keep ± 80 lines), then cap at 6,000 characters. Trimming is deterministic, so cache keys stay stable.
- **Act loop guardrails:** at most `maxAgentSteps`. Reject any `browser_navigate` to an out-of-scope URL by returning an error string to the model. Reject clicks on denylisted names the same way. The loop ends on `DONE:`, a step cap, or `BudgetExceeded`.
- **Replay:** identify the value-setting calls in the template (`fill_form`, `type`, `select_option`) and substitute the values by field label. A label the edge set doesn't cover keeps the realistic value. Keep the submit call as recorded.
- **Evidence:** `collectEvidence` reads the network requests and console messages since the submit, keeping only failed requests (≥ 400 or failed) and errors. It records the final URL and a 2k-character snapshot excerpt.
- **Judge rules:** the hard rules (5xx or exception → unexpected, critical) run **before** the LLM. Then comes the LLM verdict with a required `evidenceQuote`. Severity: category `crash` → critical, otherwise major.
- **Issue shape:** `type: 'form-unexpected'`, title `"<purpose>: <set name> → <category>"`, evidence `{ set, values, reason, evidenceQuote, failedRequests, consoleErrors }`.

**Tests:** `toToolDefs` filtering, snapshot trimming, replay substitution and the hard judge rules as unit tests. The plan → act → judge path is an integration test with `FakeProvider` and a real MCP server against bug-zoo `/contact`.

---

### M-11 · flows

**Purpose:** turn what the agent did into regression tests a human can review and keep. Only tests that actually pass are written.

**Files and public API**

| File | Exports |
|---|---|
| `label.ts` | `labelFlows(forms, pages): Flow[]` |
| `codegen.ts` | `toSpec(flow, forms, baseURL): { code: string } \| { skip: string }` |
| `verify.ts` | `verifySpec(code, name, cfg): Promise<{ ok: boolean; error?: string; path?: string }>` |
| `index.ts` | `generateFlows(store, cfg, log)` |

**Design details**

- **Labelling:** a score per flow kind from three signals: the URL keyword (+2), the field set (+3) and `plan.flow` (+2). Take the highest score ≥ 3. A form can belong to one flow only. Checkout chains: if an add-to-cart form's page is an ancestor of the checkout form's page, the flow includes both, in visit order.
- **Codegen mapping:** see the table in task 3.12. Element references come from the MCP call's `element` description. Map them to `getByRole(role, { name })` when the snapshot provides role and name, and to `getByLabel(label)` for inputs. Never use CSS selectors or `nth()` in generated code.
- **Values:** use the realistic set. Emails become `` `user+${Date.now()}@example.test` ``. Passwords become a fixed strong test password.
- **Assertion:** if the URL changed after submit, assert `toHaveURL` with a regex on the new path. Otherwise assert a visible success text taken from the post-submit snapshot (a heading or `status`/`alert` role).
- **File:** `generated-tests/pending/<flow>.spec.ts`, using `import { test, expect } from '@playwright/test'` and one `test()` per flow, with a header comment (generator, date, source URL, "review before promoting").
- **Verify:** run once with `--reporter=json` and `EXPLORER_BASE_URL`. Parse `stats.expected === 1`. On failure, keep the code in the report only, not on disk in `pending/`.

**Tests:** labelling (≥ 10 cases) and codegen snapshots for 3 recorded action logs. Verification is covered by the regression-proof script.

---

### M-12 · bug-zoo

**Purpose:** an honest measuring stick. Because we know exactly which bugs exist, detection rate and false positives are numbers, not opinions.

**Structure**

| Path | Contents |
|---|---|
| `server.js` | Express app, routes, API, `/__zoo/stats` (click counters, debug only) |
| `bugs.js` | `on(idOrSlug): boolean`, which reads `BUGS` |
| `bugs.json` | Answer key: id, slug, phase, `match` rules, plus `expectedNoise` |
| `routes.json` | Every reachable route, including the menu-only and SPA routes (used by the crawler test) |
| `views/` | EJS layout plus one view per page. The layout has a nav with the "More" dropdown and a footer |
| `public/spa.js` | The `/account/*` mini-SPA (History API, renders into `main`) |
| `public/app.js` | Cart and checkout client logic (where B04 and B14 live) |

**Design details**

- Every bug is a small `if (on('B03')) { ... } else { ... }` branch, so `BUGS=none` gives correct behaviour. Keep the bug and the fix side by side.
- The clean behaviour must be genuinely clean: all images have `alt`, all inputs have labels, contrast passes, every link resolves. Otherwise the false-positive count is meaningless.
- No database. State is in memory and resets on restart. Signup stores users in a `Map`.
- Starts in under 1 s and has no build step, so the integration tests and CI can spin it up quickly.

**Spec of pages and bugs:** section 13.

---

## 9. Phase 1 — Foundation (M0)

**Goal:** a repo where code can be written safely and run. **Branch:** `m0-foundation`. **Estimate:** week 1.

**Phase brief**

| | |
|---|---|
| **Why this phase exists** | Every later task depends on shared types, config and a target app. Getting them right first avoids rewrites across modules. |
| **Entry criteria** | Empty folder, Node ≥ 22, Git. |
| **Modules built** | M-01 core (complete), M-02 config (complete), M-03 cli (skeleton), M-12 bug-zoo (page bugs B01–B10) |
| **Deliverables** | Scaffolded repo, `core/types.ts`, URL utilities with tests, config loader, CLI that prints the resolved config, bug-zoo with 10 page bugs, CI for lint/type/test |
| **Out of this phase** | Any browser automation in `src/`, any LLM code |
| **Main risks** | Over-engineering config. Keep it to section 7 exactly. |


### Task 1.1 — Repo scaffold
- [ ] `git init`, root `package.json` (`"type": "module"`, `"bin": { "explorer": "dist/cli.js" }`, `"engines": { "node": ">=22" }`, workspaces).
- [ ] `tsconfig.json`: `strict`, `module`/`moduleResolution` `NodeNext`, `target` `ES2023`, `outDir` `dist`, `rootDir` `src`.
- [ ] ESLint flat config with `typescript-eslint` recommended-type-checked; Prettier (single quotes, width 100).
- [ ] `.gitignore`: `node_modules`, `dist`, `.env`, `.explorer-cache`, `report`, `test-results`, `playwright-report`, `.auth`, `generated-tests/pending/*` with `!generated-tests/pending/.gitkeep`.
- [ ] `.env.example`, `README.md` stub, `PROGRESS.md` from section 17.
- [ ] Install the deps from section 3.3 and run `npx playwright install chromium`.

**Verify:** `npm run typecheck && npm run lint && npm test` passes (Vitest with a placeholder test).

### Task 1.2 — Logger, hash, budget
- [ ] `core/logger.ts` (levels, `--verbose`), `core/hash.ts` (`sha256(str)`, `shortHash(str, 12)`), `core/budget.ts` (`Budget` with `pages`, `deadline`, `llmCalls`; `exhausted(): StopReason | null`).
- [ ] Unit tests for hash and budget.

### Task 1.3 — Core types + URL utilities
- [ ] `core/types.ts` exactly as in section 6.
- [ ] `core/url.ts`:
  - `normalise(url, base)`: resolve relative URLs, lowercase the host, drop the `#fragment`, drop `utm_*`/`fbclid`/`gclid`, sort query params, remove the trailing slash (except root).
  - `inScope(url, config)`: check allowed domains plus include/exclude regexes.
  - `patternOf(url)`: replace numeric or uuid-like path segments with `:id` (`/products/42` → `/products/:id`).
- [ ] At least 20 unit test cases covering all three functions.

**Verify:** `npm test` (all url tests green).

### Task 1.4 — Config
- [ ] `config/schema.ts` (zod, all defaults from section 7), `config/define.ts`, `config/load.ts`. The loader imports `.ts` config via `tsx` or dynamic `import()` and merges CLI flags on top.
- [ ] Validation errors print a readable path and message, then exit with code `2`.
- [ ] Unit tests: defaults applied, flags override file, invalid values rejected.

### Task 1.5 — CLI skeleton
- [ ] `src/cli.ts` with every flag from section 7. For now it loads the config and prints the resolved config, with secrets redacted.
- [ ] It refuses non-localhost targets without `--i-have-permission` (exit 2).

**Verify:** `npm run dev -- http://localhost:3000 --depth 2` prints the config with `maxDepth: 2`. `npm run dev -- https://example.com` exits 2.

### Task 1.6 — bug-zoo (page bugs 1–10)
- [ ] Build the Express + EJS app as described in section 13, with page bugs **B01–B10** behind `BUGS` switches.
- [ ] Add `bug-zoo/bugs.json` (answer key) with entries for all 14 bugs. Form bugs are marked `"phase": 3`.
- [ ] `npm run zoo` starts it on port 3000. `BUGS=none npm run zoo` starts the clean app.

**Verify:** `curl -s -o /dev/null -w '%{http_code}' localhost:3000/about-us` returns `404` with `BUGS=all` and `200` with `BUGS=none`. Spot-check 3 other bugs by hand.

### Task 1.7 — CI: lint and unit tests
- [ ] `.github/workflows/ci.yml`: on push and PR, run Node 22, `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`.

### 🛑 CHECKPOINT M0
- [ ] `npm run lint && npm run typecheck && npm test` is green locally.
- [ ] bug-zoo runs with `BUGS=all` and `BUGS=none`.
- [ ] CI workflow file is valid; it's green after push if a remote exists.
- [ ] Update `PROGRESS.md`, commit, **stop and report.**

---

## 10. Phase 2 — Deterministic core (M1–M3)

**Goal:** a useful tool with **zero LLM calls**: it maps the app, finds page-level bugs and writes a report. **Estimate:** weeks 2–4.

**Phase brief**

| | |
|---|---|
| **Why this phase exists** | It proves the tool is useful without AI. Crawling and checks are deterministic, free and fast, and they produce most of the findings. |
| **Entry criteria** | CHECKPOINT M0 approved. |
| **Modules built** | M-05 crawler, M-06 checks, M-07 store, M-08 report, M-04 orchestrator (v1), M-03 cli (full run path) |
| **Deliverables** | `explorer <url> --no-forms` crawls bug-zoo, finds ≥ 9/10 page bugs, writes `results.json` and an offline HTML report with screenshots and traces. Score script. |
| **Out of this phase** | `src/llm`, `src/agent`, `src/flows` must not exist yet |
| **Main risks** | Crawler flakiness on menus and SPAs (see pitfalls), runaway URL spaces, slow axe runs. Measure the run time at every checkpoint. |


### Milestone M1 — Crawler (branch `m1-crawler`)

#### Task 2.1 — Queue
- [ ] `crawler/queue.ts`: a FIFO of `{ url, depth, parentId, reachedBy }` that dedupes on the normalised URL plus SPA state key. It enforces `maxDepth`, `maxPages` and `maxPerPattern`. Order is deterministic: discovery order, with ties broken by URL string.
- [ ] Unit tests for dedupe, limits and deterministic order.

#### Task 2.2 — Element discovery
- [ ] `crawler/discover.ts`: on a loaded page, collect candidates using locators:
  - `a[href]` that are in scope (CR-2),
  - `getByRole('button')`, `getByRole('menuitem')`, `getByRole('tab')`, `[aria-haspopup]`, `[aria-expanded="false"]` (CR-4).
- [ ] Return `{ kind, label (accessible name), locator description }`. Skip elements that are hidden or disabled.
- [ ] `crawler/denylist.ts`: matches the accessible name, text, `href` and `formaction` against the denylist regexes (case-insensitive). Add unit tests.

#### Task 2.3 — Interaction and SPA capture
- [ ] For each non-link candidate (in label order, at most 20 per page):
  - click it, or hover if it has `aria-haspopup` and the click did nothing,
  - wait for network idle (max 2 s),
  - if the URL changed, enqueue the new URL with `reachedBy.kind` = `button`/`menu`/`tab`/`spa` and navigate back,
  - otherwise, collect newly visible in-scope links and enqueue them.
- [ ] `crawler/spa.ts`: listen for `framenavigated` on the main frame. A History API change counts as a new page (CR-6). The SPA state key is a hash of the accessible names in the `main` landmark (or `body` when there's no landmark).
- [ ] Never click a denylisted element. Log `skip (denylist): "Delete account"` at debug level.

#### Task 2.4 — Crawl loop
- [ ] `crawler/crawler.ts`: one browser, and **one new context per page visit** (so per-page tracing is simple). Navigate with `waitUntil: 'load'`, then wait for network idle with a 5 s cap. Record status, title and `loadMs`. Run discovery and interactions, then emit a `PageRecord`.
- [ ] Respect `Budget`. Record the `stopReason`.
- [ ] Load `auth.storageState` into every context when set (CR-7). Respect `robots.txt` for non-localhost targets (CR-8; a simple parser is enough).
- [ ] The crawler exposes a hook `onPage(page, record)` so the checks can attach without the crawler importing checks.

#### Task 2.5 — Wire to CLI and integration test
- [ ] `run.ts` (first version): load config → crawl → print the site map as an indented tree.
- [ ] `test/integration/crawl.zoo.test.ts`: start bug-zoo in `beforeAll` (with `BUGS=all`, port 3100), crawl with the defaults, and assert:
  - ≥ 95% of the routes in `bug-zoo/routes.json` (written in this task, listing every reachable route including the menu-only and SPA routes) are present,
  - the page count is ≤ `maxPages`, and no page has depth > `maxDepth`,
  - the "Delete account" button was never clicked (bug-zoo exposes `GET /__zoo/stats` with click counters).

### 🛑 CHECKPOINT M1
- [ ] The integration test passes. Report coverage: X/Y routes.
- [ ] Two consecutive runs produce identical page lists (paste a diff showing they're the same).
- [ ] **Stop and report.**

### Milestone M2 — Page checks (branch `m2-checks`)

#### Task 2.6 — Listeners
- [ ] `checks/attach.ts`: before navigation, attach `response`, `requestfailed`, `console` and `pageerror` listeners. Collect the events into a per-page `PageEvents` buffer. Use `request.resourceType()` to separate `document` from `fetch`/`xhr`.

#### Task 2.7 — Individual checks
- [ ] `links.ts` (CHK-1): any `document` response ≥ 400 → `http-error` (5xx critical, 4xx major). For in-scope links that weren't crawled (because of limits), and for off-scope links on the page, send `HEAD` (falling back to `GET`) with a concurrency of 4, and record ≥ 400 responses as `broken-link` (major) with the referring page.
- [ ] `network.ts` (CHK-2): any `fetch`/`xhr` with status ≥ 400, or a `requestfailed`, becomes `api-failure` (major), with method, URL, status, and the action that was in progress (the crawler sets a `currentAction` label).
- [ ] `console.ts` (CHK-3): `console` messages of type `error` become `console-error` (minor). `pageerror` becomes `page-exception` (critical), with the stack. Messages matching `checks.ignoreConsole` are ignored.
- [ ] `timing.ts` (CHK-4): `loadMs > slowPageMs` gives `slow-page` (minor). Store the navigation timing fields in the evidence.
- [ ] `a11y.ts` (CHK-5): `new AxeBuilder({ page }).withTags(axeTags).analyze()`. Each violation becomes one `a11y` issue per rule per page. Severity: impact `critical`/`serious` → major; `moderate`/`minor` → minor. Evidence holds the rule id, help URL, node count and the first 3 targets.
- [ ] Each check gets a unit test using recorded fixtures (fake event objects). No browser needed.

#### Task 2.8 — Evidence (CHK-6)
- [ ] `checks/evidence.ts`: start context tracing (`screenshots: true, snapshots: true`) for every visit. After the checks run, if the page has ≥ 1 issue, save a full-page screenshot to `report/assets/<pageId>.png` and the trace to `report/assets/<pageId>.zip`. Otherwise stop tracing without saving it.

#### Task 2.9 — Store, grouping, severity
- [ ] `store/store.ts`: `addPage`, `addIssue`, `addForm`, `addFlow`, `toResult()`.
- [ ] `store/group.ts` (CHK-7): fingerprint = `type + normalised message` (strip numbers, ids and URLs' query strings). Issues with the same fingerprint merge: `occurrences++`, and `pageIds` is extended. Add unit tests.
- [ ] `store/severity.ts`: a single mapping table, unit-tested.
- [ ] Write `report/results.json` (REP-3).

#### Task 2.10 — Score script
- [ ] `scripts/score.ts`: match the issues in `results.json` against `bug-zoo/bugs.json` (each bug has a `match` object: `type` plus `urlPattern` and/or `messageIncludes`/`axeRule`). Print a table of found and missed bugs, plus the **false positives**: issues that match no bug and aren't in `bugs.json`'s `expectedNoise` list. Exit 0 always. It's a measuring tool, not a gate.

### 🛑 CHECKPOINT M2
- [ ] `npm run explore:zoo -- --no-forms` followed by `npm run score` gives ≥ **9/10** page bugs (B01–B10) and ≤ **2** false positives.
- [ ] With `BUGS=none`, the run gives ≤ 2 issues in total.
- [ ] Paste the score output into `PROGRESS.md`. **Stop and report.**

### Milestone M3 — Report (branch `m3-report`)

#### Task 2.11 — HTML report (REP-1, REP-2)
- [ ] `report/build.ts` reads `results.json` **only** and writes `report/index.html`. All CSS and JS are inlined, so it works offline from `file://`.
- [ ] Sections:
  1. **Header:** base URL, date, duration, pages crawled, stop reason, LLM calls / cache hits / est. cost (shown once Phase 3 exists).
  2. **Summary cards:** issues by severity and by type.
  3. **Site map:** a collapsible tree by `parentId`. Each node shows the path, status and issue count badge. Clicking a node filters the issues table.
  4. **Issues table:** severity, type, title, page(s), occurrences. Filters by type, severity and free-text search. A row expands to show the message, evidence (pretty JSON), the screenshot thumbnail (click to enlarge) and the trace command, `npx playwright show-trace report/assets/<id>.zip`, with a copy button.
  5. **Forms** (Phase 3): purpose, input sets, verdicts.
  6. **Generated tests** (Phase 3): flow, file path, verified state, code preview.
- [ ] Escape every string from the page or the LLM before inserting it into HTML (XSS-safe report).
- [ ] `explorer report <results.json>` rebuilds the HTML without crawling.

#### Task 2.12 — Orchestrator v1
- [ ] `run.ts`: config → crawl (with checks attached via hook) → store → `results.json` → HTML → exit code by `failOn` (CI-2). The `--no-forms` path is the default until Phase 3.
- [ ] Final console summary: `50 pages · 14 issues (3 critical, 6 major, 5 minor) · report/index.html`.

### 🛑 CHECKPOINT M3
- [ ] Open `report/index.html` from disk. Confirm the site map, filters, screenshots and the trace command all work. Take a screenshot of the report for the README later (`docs/report.png`).
- [ ] The default run on bug-zoo with `--no-forms` takes **≤ 5 min**.
- [ ] Merge M1–M3 to `main`. **Stop and report.** Phase 2 is a complete, demoable tool.

---

## 11. Phase 3 — AI layer (M4–M5)

**Goal:** the LLM probes forms through Playwright MCP, and the flows it discovers become tests. **Estimate:** weeks 5–6.

**Phase brief**

| | |
|---|---|
| **Why this phase exists** | It adds the AI-assisted part: an LLM drives the browser through Playwright MCP to probe forms, then the flows it discovered become regression tests. |
| **Entry criteria** | CHECKPOINT M3 approved; `main` contains Phases 1–2; a `GEMINI_API_KEY` is available (OpenAI key optional). |
| **Modules built** | M-09 llm, M-10 agent, M-11 flows, M-04 orchestrator (v2), M-12 bug-zoo (form bugs B11–B14) |
| **Deliverables** | Form probing with plan/act/replay/judge, disk cache, provider comparison table, verified generated tests for bug-zoo and Juice Shop, regression-proof table |
| **Out of this phase** | CI deployment, README polish |
| **Main risks** | Cost and rate limits (use the cache and fake provider in tests), MCP tool changes (pin the version), LLM false positives (evidence-required judge), flaky generated tests (role locators, unique data) |


### Milestone M4 — LLM form probing (branch `m4-agent`)

#### Task 3.0 — bug-zoo form bugs
- [ ] Add form bugs **B11–B14** from section 13 behind their switches. Update `bugs.json`.

#### Task 3.1 — LLM providers
- [ ] Recheck the model IDs and prices from section 3.2 against the providers' pricing pages. Update `pricing.ts` and note any changes in `PROGRESS.md`.
- [ ] `llm/provider.ts` (interface from section 6).
- [ ] `llm/gemini.ts` using `@google/genai`: map `messages`/`tools` to Gemini contents and `functionDeclarations`. When `jsonSchema` is set, use JSON response mode with the schema. Map `usageMetadata` to `usage`.
- [ ] `llm/openai.ts` using `openai`: map to tool/function calling and JSON-schema structured output. Map `usage`.
- [ ] `llm/fake.ts`: a scripted provider that returns queued replies keyed by `purpose`. **All unit and integration tests use this provider.**
- [ ] `llm/retry.ts`: retry on 429/5xx with exponential backoff and jitter, 3 tries, max 20 s.
- [ ] `llm/meter.ts`: counts calls, cache hits and tokens, and estimates cost. Enforces `maxLlmCalls` by throwing `BudgetExceeded`.
- [ ] Smoke script `scripts/llm-smoke.ts`: one tiny JSON-schema call to each configured provider. Run it by hand only. It's never part of CI unit tests.

#### Task 3.2 — Cache (AI-7)
- [ ] `llm/cache.ts`: `key = sha256(JSON.stringify({ provider, model, promptVersion, system, messages, tools: toolNames, jsonSchema, temperature }))`. The file is `.explorer-cache/<key[0..1]>/<key>.json` containing `{ reply, createdAt }`.
- [ ] A wrapper `cachedProvider(inner, cache, meter)` checks the cache before calling and counts hits. `--no-cache` bypasses reads but still writes.
- [ ] Unit tests: same request gives a hit, a changed prompt version gives a miss, and no API key appears in the key or the file.

#### Task 3.3 — Form detection and queue (AI-1)
- [ ] During the crawl, for each page, collect `<form>` elements and orphan input groups. Build a `FormRecord` with fields (label via accessible name, role, name, required, type). Dedupe by `FormRecord.id`. Cap at `forms.maxForms`, prioritising forms whose fields look like signup, login, checkout or search.

#### Task 3.4 — MCP client (AI-2)
- [ ] `agent/mcp.ts`: spawn `npx @playwright/mcp@<pinned> --headless --isolated --browser chromium` (add `--storage-state <file>` if configured and the server supports it; otherwise log in through the agent's first steps and record a deviation) using `StdioClientTransport`. Connect with `Client`.
- [ ] `listTools()` → filter to the **allowlist**: `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_fill_form`, `browser_select_option`, `browser_press_key`, `browser_wait_for`, `browser_navigate_back`, `browser_network_requests`, `browser_console_messages`. Log any allowlisted tool that's missing as a warning.
- [ ] `callTool(name, args)` wraps the SDK. Every call is appended to the current form's `actionLog` as an `McpCall`, with a ≤ 200-char summary (AI-5).
- [ ] `agent/tools.ts`: convert the MCP tool `inputSchema` into `ToolDef`. **Only the model-facing subset** goes in: navigate, snapshot, click, type, fill_form, select_option, press_key, wait_for. Network and console tools are reserved for the orchestrator.
- [ ] Shut down cleanly: close the client and kill the child process on exit or error.

#### Task 3.5 — Plan step
- [ ] `agent/plan.ts`: navigate to the form's URL via MCP, call `browser_snapshot`, trim the snapshot to the form's region (≤ 6k chars), then send `plan.v1` with `PlanSchema` (section 14). Validate with zod. If the result is invalid, retry once, then record an `llm-error` issue.
- [ ] Cap the sets at `maxFormSets` (1 realistic plus ≤ 6 edge cases).

#### Task 3.6 — Act step (agentic loop)
- [ ] `agent/act.ts`: system prompt `act.v1` gets the realistic input set and the goal "complete this form as a real user and submit it". Loop:
  1. send the messages and tools, and get the reply,
  2. for each tool call, run it via MCP, append a `tool` message with the result (trim snapshots to ≤ 6k chars),
  3. stop when the model replies with no tool calls and a final text `DONE: <one line>`, or after `maxAgentSteps`, or on `BudgetExceeded`.
- [ ] The action log from this session is the **template** for both replay and codegen.

#### Task 3.7 — Replay step (no LLM)
- [ ] `agent/replay.ts`: for each edge-case set, reset (navigate to the form URL), then replay the template's `browser_fill_form`/`browser_type`/`browser_select_option` calls with the values replaced by field label, and replay the click/press that submitted. No model calls happen here.

#### Task 3.8 — Evidence and judge (AI-3, AI-4)
- [ ] `agent/evidence.ts`: after every submit (act and each replay), the **orchestrator** calls `browser_network_requests` and `browser_console_messages` and takes a fresh `browser_snapshot`. It extracts: requests with status ≥ 400, console errors, the current URL and a snapshot excerpt (≤ 2k chars).
- [ ] `agent/judge.ts`: send `judge.v1` with the form purpose, input set, evidence and `JudgeSchema`. Model is `smartJudgeModel` if `--smart` is set. The verdict must cite evidence; if `verdict === 'unexpected'` and `evidenceQuote` is empty, downgrade to `expected` and log it.
- [ ] Hard rule, no LLM needed: any 5xx response or uncaught exception after submit is `unexpected`, **severity critical**, even if the judge disagrees.
- [ ] Unexpected results become `form-unexpected` issues (critical for crashes or 5xx, major for logic). A screenshot is taken via MCP `browser_take_screenshot` if available; otherwise skip it.

#### Task 3.9 — Wire into orchestrator
- [ ] `run.ts`: after the crawl, if `forms.enabled`, then for each queued form run plan → act → replay → judge, and keep the run going on errors. Close MCP at the end. The report shows the Forms section and LLM usage.
- [ ] Integration test with the **fake provider** and a real MCP server against bug-zoo's contact form. Script the fake replies so the test is deterministic, and assert that the action log, results and issues are produced.

#### Task 3.10 — Provider gate
- [ ] Run against bug-zoo (`BUGS=all`) with Gemini, then with OpenAI (if a key is available). For each run, record: form bugs found (B11–B14), false positives, LLM calls, tokens, est. cost and duration.
- [ ] Put the comparison table in `PROGRESS.md` and later the README. Keep Gemini as the default unless OpenAI finds more bugs with ≤ equal false positives.

### 🛑 CHECKPOINT M4
- [ ] ≥ **3/4** form bugs found with the default provider.
- [ ] A cold run's est. cost is ≤ **$0.50**. The second run, with a warm cache, shows **0 LLM calls** (all cache hits).
- [ ] The full run on bug-zoo takes ≤ **10 min**.
- [ ] **Stop and report** with the provider gate table.

### Milestone M5 — Test generation (branch `m5-tests`)

#### Task 3.11 — Flow labelling (GEN-1)
- [ ] `flows/label.ts`: a pure function using the URL keywords (`signup|register`, `login|signin`, `search`, `cart`, `checkout`), the field sets (email + password + confirm → signup; email + password → login; quantity / add-to-cart button → add-to-cart; address + card/payment → checkout) and `plan.flow`. Unit tests with ≥ 10 cases.
- [ ] Multi-step flows: checkout = add-to-cart form → cart → checkout form. Chain the forms in visit order when the crawler's `parentId` links them.

#### Task 3.12 — Codegen (GEN-2)
- [ ] `flows/codegen.ts`: action log → `.spec.ts` string. Mapping:

  | MCP call | Playwright code |
  |---|---|
  | `browser_navigate {url}` | `await page.goto('<path>')` (relative to `baseURL`) |
  | `browser_fill_form {fields}` / `browser_type {element, text}` | `await page.getByLabel('<label>').fill('<value>')` |
  | `browser_click {element}` | `await page.getByRole('<role>', { name: '<name>' }).click()` |
  | `browser_select_option` | `await page.getByLabel('<label>').selectOption('<value>')` |
  | `browser_press_key {key}` | `await page.keyboard.press('<key>')` |

  Labels and roles come from the MCP call args (the element description) and the snapshot. If a call has no resolvable label or role, skip codegen for that flow and record the reason.
- [ ] Add ≥ 1 end-state assertion: `await expect(page).toHaveURL(/…/)` if the URL changed after the submit, otherwise `await expect(page.getByText('<success text from snapshot>')).toBeVisible()`.
- [ ] Unique values: signup emails use `` `user+${Date.now()}@example.test` `` so re-runs don't collide.
- [ ] Header comment: generated by explorer, run date, flow, source form URL, "review before promoting".
- [ ] Unit tests: snapshot tests of the generated code for 3 recorded action logs.

#### Task 3.13 — Verify and write (GEN-3)
- [ ] `generated-tests/playwright.config.ts` with `baseURL` from an env var `EXPLORER_BASE_URL`.
- [ ] `flows/verify.ts`: write the spec to a temp folder, run `npx playwright test <file> --config generated-tests/playwright.config.ts --reporter=json`, then parse the result. If it passes, move the file to `generated-tests/pending/<flow>.spec.ts` and set `verified: true`. If it fails, keep it out, set `failReason`, and show the failure in the report.
- [ ] Report section 6 is populated.

#### Task 3.14 — Regression proof
- [ ] Script `scripts/regression-proof.ts`: for each verified test, start bug-zoo with `BUGS=none` (the test must pass), then with only that flow's related bug switched on (the test must fail). Print a table. Related bugs: signup → B11/B12, checkout → B14.
- [ ] Run the generation against Juice Shop too (Docker: `docker run -d -p 3001:3000 bkimminich/juice-shop`) and aim for signup (register) plus one more flow. Juice Shop has a welcome/cookie dialog, so the crawler and tests must dismiss it. Add a config `preActions` list of selectors to click on first load if that's needed, and record it as a deviation.

### 🛑 CHECKPOINT M5
- [ ] Signup and checkout tests are generated and verified for bug-zoo. At least 2 tests are generated for Juice Shop.
- [ ] The regression-proof table shows every bug-zoo test passing on the clean app and failing with its bug on.
- [ ] Merge M4–M5 to `main`. **Stop and report.**

---

## 12. Phase 4 — Ship (M6)

**Goal:** a public, credible project a reviewer can open in one click. **Branch:** `m6-ship`. **Estimate:** week 7.

**Phase brief**

| | |
|---|---|
| **Why this phase exists** | A portfolio project is only as good as how quickly a reviewer can see it work. This phase makes it public, automated and documented. |
| **Entry criteria** | CHECKPOINT M5 approved. Repository can be made public. `GEMINI_API_KEY` added as a GitHub secret. |
| **Modules built** | No new modules. CI workflows, README, demo assets. |
| **Deliverables** | Green CI badge, live report on GitHub Pages, README with quick start, diagram, results and demo GIF, final numbers and resume bullets |
| **Out of this phase** | New features. Stretch goals go in the README roadmap only. |
| **Main risks** | Secrets in fork PRs (fall back to `--no-forms`), Pages permissions, CI run time on shared runners |


#### Task 4.1 — Explore workflow (CI-1)
- [ ] `.github/workflows/explore.yml`, triggered on push to `main`, `workflow_dispatch` and a weekly schedule:
  1. checkout, setup Node 22 with npm cache, `npm ci`, `npx playwright install --with-deps chromium`;
  2. `actions/cache` for `.explorer-cache`, with key `llm-${{ hashFiles('src/agent/prompts/**', 'bug-zoo/**') }}` and restore-keys `llm-`;
  3. start bug-zoo in the background (`BUGS=all`), then wait-on `http://localhost:3000`;
  4. `npx tsx src/cli.ts http://localhost:3000 --fail-on none` with `GEMINI_API_KEY: ${{ secrets.GEMINI_API_KEY }}`;
  5. `npm run score >> $GITHUB_STEP_SUMMARY`;
  6. `actions/upload-artifact` for `report/`;
  7. on `main` only, deploy `report/` to GitHub Pages (`actions/upload-pages-artifact` + `actions/deploy-pages`, with `permissions: pages: write, id-token: write`).
- [ ] If the secret is missing (for example on fork PRs), run with `--no-forms` instead of failing.

#### Task 4.2 — Juice Shop workflow
- [ ] `.github/workflows/juice-shop.yml`, `workflow_dispatch` only: a Juice Shop service container on port 3000, then run explorer and upload the report.

#### Task 4.3 — README (NF-10)
- [ ] Sections: one-paragraph pitch, demo GIF, live report link, **Quick start in 3 commands**, how it works (architecture diagram as Mermaid), what it checks, LLM design (plan/act/replay/judge, caching, cost numbers), results on bug-zoo (score table, provider comparison), generated test example, configuration reference, safety notes, limitations, roadmap (stretch goals).
- [ ] Quick start (verify it works on a clean clone):
  ```
  npm ci && npx playwright install chromium
  npm run zoo &          # starts the demo app
  GEMINI_API_KEY=... npx tsx src/cli.ts http://localhost:3000
  ```

#### Task 4.4 — Demo and final numbers
- [ ] Record a 2-minute GIF or video: start bug-zoo → run explorer → open the report → expand an issue → open a trace → show a generated test.
- [ ] A final cold run plus a warm run on bug-zoo. Put the final score, duration, cost and test results into the README and `PROGRESS.md`.
- [ ] Draft updated resume bullets with the real numbers (for example "found 13 of 14 seeded bugs; $0.31 per run; 0 API calls on cached re-runs") in `PROGRESS.md` for the human.

### 🛑 CHECKPOINT M6 — Project complete
- [ ] CI badge green. The Pages URL shows the latest report.
- [ ] Every item in section 15 is checked.
- [ ] **Stop and report** with the final numbers and links.

---

## 13. bug-zoo specification

**Stack:** Express + EJS, static assets in `public/`, in-memory data (no DB). Port from `PORT` (default 3000).

**Pages:** `/` home · `/products` (paginated, `?page=`) · `/products/:id` · `/search?q=` · `/cart` · `/checkout` (fake payment, no real gateway) · `/signup` · `/login` · `/contact` · `/about` · `/account` (**SPA area**: `public/spa.js` uses the History API for `/account/profile`, `/account/orders`, `/account/settings`) · a nav with a dropdown "More" menu (opened by a button with `aria-haspopup`) · a "Delete account" button on `/account/settings` (it must never be clicked; the server counts clicks at `/__zoo/stats`).

**Switches:** `bugs.js` exports `on(id)`, which reads `process.env.BUGS` (`all`, `none` or a comma list of IDs or slugs). The default is `all`.

**API:** `/api/products`, `/api/reviews/:id`, `/api/cart`, `/api/signup`, `/api/contact`, `/api/checkout`.

| ID | Slug | Bug when on | Type | Detector | Phase |
|---|---|---|---|---|---|
| B01 | `broken-footer-link` | Footer link `/about-us` → 404 (the real page is `/about`) | broken-link | CHK-1 | 2 |
| B02 | `products-page3-500` | `/products?page=3` → 500 | http-error | CHK-1 | 2 |
| B03 | `reviews-api-500` | `/products/:id` fetches `/api/reviews/:id` → 500 | api-failure | CHK-2 | 2 |
| B04 | `cart-typeerror` | `/cart` script throws `TypeError` on load | page-exception | CHK-3 | 2 |
| B05 | `slow-search` | `/search` waits 4 s before responding | slow-page | CHK-4 | 2 |
| B06 | `img-no-alt` | Product images without `alt` | a11y (`image-alt`) | CHK-5 | 2 |
| B07 | `contact-no-labels` | Contact form inputs without labels | a11y (`label`) | CHK-5 | 2 |
| B08 | `low-contrast-button` | Checkout button with low contrast | a11y (`color-contrast`) | CHK-5 | 2 |
| B09 | `hidden-menu-404` | "More → Press" menu item → `/press` 404 (only visible after opening the dropdown) | broken-link | CR-4 + CHK-1 | 2 |
| B10 | `spa-orders-rejection` | `/account/orders` logs an unhandled promise rejection | console-error / page-exception | CR-6 + CHK-3 | 2 |
| B11 | `signup-empty-password` | Signup accepts an empty password and shows "Welcome" | form-unexpected | AI-4 | 3 |
| B12 | `signup-long-name-500` | Signup with name > 255 chars → 500 | form-unexpected (critical) | AI-3 + AI-4 | 3 |
| B13 | `contact-emoji-stack` | Contact message containing emoji → page shows a raw stack trace | form-unexpected | AI-3 + AI-4 | 3 |
| B14 | `checkout-negative-qty` | Quantity `-1` is accepted and the total goes negative | form-unexpected | AI-4 | 3 |

**`bugs.json` entry shape:**

```json
{ "id": "B03", "slug": "reviews-api-500", "phase": 2,
  "match": { "type": "api-failure", "urlPattern": "/api/reviews/" } }
```

Also add `"expectedNoise": []` for known benign issues, so the scorer doesn't count them as false positives. Only add an item to it with a reason.

**With `BUGS=none`:** every page returns 200, there are no console errors, axe finds no serious or critical violations on any page, and all forms validate properly (password required, name ≤ 100 chars, emoji is fine, quantity ≥ 1).

---

## 14. LLM prompts and schemas

Prompts live in `src/agent/prompts/*.v1.md` and are loaded at runtime. **Changing a prompt means creating `v2`** and updating the reference. Never edit a released version in place (doing so would silently mix cache entries).

### plan.v1 — system prompt (outline)

> You are a QA engineer exploring a web form. You are given the page URL and an accessibility snapshot of the form. Return JSON only, matching the schema. Describe the form's purpose in one line. Classify the flow if it is one of signup, login, search, add-to-cart or checkout. Produce exactly one realistic input set and up to N edge-case sets. Choose edge cases from: empty required fields, very long text (300+ chars), unicode and emoji, wrong type (letters in number fields, invalid email), boundary numbers (0, -1, very large), whitespace-only. Use the field labels exactly as they appear in the snapshot as keys. Do not invent fields.

```ts
const PlanSchema = z.object({
  purpose: z.string().max(120),
  flow: z.enum(['signup', 'login', 'search', 'add-to-cart', 'checkout']).nullable(),
  sets: z.array(z.object({
    name: z.string().max(40),
    kind: z.enum(['realistic', 'edge']),
    values: z.record(z.string(), z.string()),
  })).min(1).max(7),
});
```

### act.v1 — system prompt (outline)

> You control a browser through tools. Goal: complete and submit the form at the current page as a real user would, using exactly these values: {values}. Use browser_snapshot to see the page. Prefer browser_fill_form for multiple fields. Do not navigate away from the site. Do not click anything labelled delete, remove, logout or pay unless it is the form's own submit button. When the form has been submitted and the page has responded, reply with the text `DONE: <one-line description of what happened>` and no tool calls.

### judge.v1 — system prompt (outline)

> You are judging whether a web form behaved correctly. Given: the form purpose, the input set (name, kind, values), and evidence after submit (final URL, failed requests, console errors, snapshot excerpt). Decide if the behaviour is expected. Realistic input should succeed. Invalid input should be rejected with a clear validation message, not accepted and not crash. Server errors, stack traces, negative totals, or accepting clearly invalid input are unexpected. Quote the exact evidence that supports your verdict. Return JSON only.

```ts
const JudgeSchema = z.object({
  verdict: z.enum(['expected', 'unexpected']),
  category: z.enum(['crash', 'accepted-invalid', 'rejected-valid', 'wrong-result', 'ok']),
  reason: z.string().max(200),
  evidenceQuote: z.string().max(300),
});
```

Convert the zod schemas with `z.toJSONSchema()` for the providers' structured-output options. Always validate the reply with the same zod schema.

---

## 15. Definition of done

**Functional**
- [ ] All **Must** requirements from the spec are implemented: CR-1–6, CHK-1–6, AI-1–7, GEN-1–3, REP-1–3, CI-1.
- [ ] **Should** items (CR-7, CR-8, CHK-7, CI-2) are done or listed as known gaps in the README.

**Measured on bug-zoo (`BUGS=all`)**
- [ ] ≥ 12/14 bugs found, ≤ 3 false positives (from `npm run score`).
- [ ] A default run takes ≤ 10 min on a GitHub-hosted runner.
- [ ] A cold-cache run is ≤ $0.50 est.; a warm-cache run has 0 LLM calls.
- [ ] ≥ 2 verified generated tests, each proven to fail with its bug on.

**Quality**
- [ ] Lint, typecheck and unit tests are green; integration tests are green.
- [ ] No `any` without a comment; no skipped tests.
- [ ] No secrets in the repo, cache, report or traces (grep the outputs for `AIza` and `sk-`).

**Delivery**
- [ ] Public repo, CI badge, live Pages report, README with quick start, diagram, numbers and demo GIF.
- [ ] Resume bullets updated with the real numbers in `PROGRESS.md`.

---

## 16. Known pitfalls

- **`networkidle` never settles** on apps with polling or websockets. Always cap the wait (5 s) and continue.
- **Hover menus:** some menus open only on hover and close when the mouse leaves. Hover, then query the links immediately in the same step.
- **Back navigation after a click** can fail on SPAs. If `goBack()` doesn't restore the previous URL, re-navigate to the parent URL instead.
- **Infinite URL spaces** (pagination, calendars, filters): `maxPerPattern` is the guard. Check that `patternOf` collapses them.
- **axe on every page is slow-ish** (~0.5–1.5 s). That's fine within budget, but don't run it twice per page.
- **Trace files are large.** Only save them for pages with issues (CHK-6).
- **MCP snapshots can be huge.** Always trim before sending them to the model. Snapshot size drives cost.
- **Free-tier rate limits** (Gemini): expect 429s and rely on retries and backoff. CI should mostly hit the cache.
- **MCP tool names and args change between versions.** Pin `@playwright/mcp` and read the tool list at startup. If a needed tool is missing, fail loudly with a clear message.
- **Generated tests flake** when they depend on data. Use unique emails, avoid asserting exact counts, and prefer URL or heading assertions.
- **Juice Shop** shows a welcome dialog and a cookie banner on first load. Dismiss both before crawling or testing.
- **Windows paths** in reports: always write forward-slash relative paths into HTML.

---

## 17. Progress log template

Create `PROGRESS.md` at the repo root with this content and keep it updated after every task.

```markdown
# PROGRESS

Current milestone: M0
Current task: 1.1
Last updated: YYYY-MM-DD

## Task status
### Phase 1 — Foundation
- [ ] 1.1 Repo scaffold
- [ ] 1.2 Logger, hash, budget
- [ ] 1.3 Core types + URL utilities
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

## Decisions & deviations
<!-- date — what changed — why -->

## Blockers
<!-- date — task — error output — proposed fix -->

## Resume numbers (final)
<!-- filled at 4.4 -->
```
