PROJECTS
AI-Assisted Exploratory Testing
Crawler Developer
Built a tool in TypeScript that takes a web app's URL and explores it on its own using Playwright, following
links, buttons, and menus to map the app.
Checked every visited page for broken links, server errors, failed API calls, browser console errors, slow loads,
and accessibility issues (axe-core).
Used an LLM, connected to the browser through the Playwright MCP server, to fill forms with both realistic
and edge-case inputs and flag unexpected behaviour.
Turned key flows it discovered, such as signup and checkout, into Playwright tests that can be kept as a
regression suite after review.
Limited crawl depth, page count, and domain scope, and cached model responses to keep runs fast and cheap.
Produced an HTML report with a site map, issues with screenshots and traces, and generated tests; ran it in
GitHub Actions.
Technologies / Tools Used : TypeScript, Node.js, Playwright, Playwright MCP, axe-core, OpenAI / Gemini
API, GitHub Actions

AI-Assisted Exploratory Testing Crawler: Spec, Requirements & Objectives
Dec 8, 2026 · @varad
Overview
We are building explorer (working name), a TypeScript command-line tool that takes a web app's URL, explores it without a script, and produces an HTML report of what it found plus a set of Playwright tests a person can review and keep.
One run does four things:
1.  Map the app: a Playwright crawler follows links, buttons and menus within a set domain, depth and page budget, and records every page and how it got there.
2.  Check every visited page for broken links, 5xx responses, failed API calls, console errors, slow loads and axe-core accessibility violations.
3.  Probe forms with an LLM agent that drives the browser through the Playwright MCP server, filling each form with realistic and edge-case inputs and flagging behaviour that looks wrong.
4.  Generate tests for the key flows it found (signup, login, add to cart, checkout) as Playwright .spec.ts files, kept in a review folder until a person promotes them to the regression suite.
The primary goal is a portfolio project that is finished, demoable in under 5 minutes, and backs every line of the resume entry with something a reviewer can run or read. Every resume bullet maps to a milestone in the Objectives section.
Audience for the tool itself: a QA engineer or developer who wants a fast first pass over an unfamiliar app, or a nightly smoke check in CI.
Scope
Version 1 covers exactly what the resume entry claims, on apps we run ourselves or are allowed to test. Anything not listed under In scope waits until v1 ships.
In scope (v1)
• Single-origin crawl of a public or locally hosted web app, with optional login via a stored Playwright storageState file.
• Discovery through <a href>, buttons, [role=menuitem], [role=tab] and nav menus that open on click or hover.
• Page checks: HTTP status, broken links, failed XHR/fetch, console errors and uncaught exceptions, load timing, axe-core violations.
• LLM form probing through Playwright MCP with OpenAI or Gemini, chosen by config.
• Flow detection for signup, login, search, add to cart and checkout, using URL and form heuristics plus the LLM's labels.
• Test generation into generated-tests/pending/, each file run once to confirm it passes before it is written.
• Limits: max depth, max pages, max run time, allowed domains, URL include and exclude patterns.
• An LLM response cache on disk, so a repeat run over an unchanged page costs zero API calls.
• A self-contained HTML report with site map, issues, screenshots, Playwright traces and generated tests.
• A GitHub Actions workflow that runs the tool against a demo app and uploads the report as an artifact.
Out of scope (v1)
• Multi-domain or full-internet crawling, and any site we do not have permission to test.
• Security testing (SQL injection, XSS payloads beyond plain edge-case strings), load testing.
• CAPTCHA, 2FA, email verification and payment gateways. Checkout stops at the payment step unless the demo app has a fake one.
• Visual regression (pixel diffs), mobile apps, native browser dialogs beyond auto-dismiss.
• A web UI or dashboard for the tool itself; it is a CLI plus a static report.
• Auto-merging generated tests into the suite without human review.
Stretch goals (only after v1 is done)
• Diff two runs and report new or fixed issues.
• Claude as a third model provider.
• Comment the report summary on a pull request.
• Crawl with several browser contexts in parallel.
Architecture
The crawler and page checks use the Playwright library directly, so the bulk of a run is deterministic and free; the LLM is called only for form probing, which keeps cost bounded by the number of unique forms.
The crawler hands each new form to the form agent, which acts through the Playwright MCP server and checks the cache before every model call. Form issues and the agent's action log go to the run store and the test generator, and the report is built from the run store.
Key design decisions
• Own agent loop, no framework. A small loop: the MCP TypeScript SDK client lists the MCP server's tools, passes them to OpenAI or Gemini function calling, runs the calls the model picks, and stops after a step budget (default 15 per form).
• MCP runs headless and isolated (npx @playwright/mcp@latest --headless --isolated), seeded with the same storageState as the crawler, so it never touches the crawler's browser. Sharing one browser through --cdp-endpoint is a stretch option.
• Our code, not the model, collects evidence. After each submit the orchestrator calls the MCP browser_network_requests and browser_console_messages tools itself, so failures are recorded even if the model misses them.
• Tests come from the action log. Each MCP tool call already maps to a Playwright action; the generator turns the logged calls into getByRole/getByLabel steps and adds an end-state assertion. MCP's --codegen typescript output is used where it is available.
• Page snapshots, not screenshots, go to the model. The MCP accessibility snapshot is text and far cheaper than images.
Code layout
Path
Holds
src/cli.ts, src/config.ts
Argument parsing, config loading and validation (zod)
src/crawler/
BFS queue, URL normalisation, element discovery, denylist
src/checks/
links.ts, network.ts, console.ts, timing.ts, a11y.ts
src/agent/
mcpClient.ts, loop.ts, prompts.ts, cache.ts, providers/openai.ts, providers/gemini.ts
src/flows/
Flow labelling and test generation
src/report/
HTML template and results.json writer
bug-zoo/
Demo app with seeded bugs and its answer key
.github/workflows/explore.yml
CI run against bug-zoo
Typical run
npx explorer http://localhost:3000 --depth 3 --max-pages 50 --provider gemini --out report
npx playwright show-trace report/traces/checkout-500.zip
Functional requirements
There are 30 requirements in six areas. Must items make up v1; Should items go in if time allows inside their milestone.
ID
Requirement
Priority
CR-1
Accept a start URL and a config file (explorer.config.ts); CLI flags override config values.
Must
CR-2
Visit pages breadth-first, recording each page's URL, title, depth and the action that reached it (link, button, menu).
Must
CR-3
Normalise URLs (strip fragments, sort query params, drop tracking params) so one page is visited once.
Must
CR-4
Click buttons and menu items that do not navigate, then capture newly visible links and elements.
Must
CR-5
Skip destructive actions by default: buttons or links whose text matches delete, remove, logout, cancel subscription, pay.
Must
CR-6
Treat SPA route changes (History API) as new pages.
Must
CR-7
Load an authenticated session from a storageState file.
Should
CR-8
Respect robots.txt when the target is not localhost.
Should
CHK-1
Flag every page or link that returns 4xx or 5xx, with the referring page.
Must
CHK-2
Flag failed fetch/XHR calls (network error or status ≥ 400) with method, URL, status and the action that triggered them.
Must
CHK-3
Capture console errors and uncaught page exceptions.
Must
CHK-4
Record load timing per page and flag pages over a threshold (default 3 s to load).
Must
CHK-5
Run axe-core on every page and record violations by impact (critical, serious, moderate, minor).
Must
CHK-6
Save a screenshot and a Playwright trace for every page that has at least one issue.
Must
CHK-7
Group duplicate issues (same error on many pages) into one entry with a page count.
Should
AI-1
Detect forms on visited pages and queue each unique form once.
Must
AI-2
For each form, have the LLM drive the page through Playwright MCP: fill it with one realistic input set, submit, and observe the result.
Must
AI-3
Run edge-case input sets per form: empty, too long, unicode and emoji, wrong type, boundary numbers, whitespace-only.
Must
AI-4
Have the LLM classify each outcome as expected or unexpected, with a one-line reason, and turn unexpected ones into issues.
Must
AI-5
Log every MCP tool call the agent makes, so each form session can be replayed and turned into a test.
Must
AI-6
Support OpenAI and Gemini behind one provider interface, selected by config.
Must
AI-7
Cache model responses on disk keyed by provider, model, prompt and a hash of the page snapshot.
Must
GEN-1
Label discovered flows (signup, login, search, add to cart, checkout) from URL, form fields and LLM labels.
Must
GEN-2
Emit one Playwright test per flow using role-based locators (getByRole, getByLabel) and at least one assertion on the end state.
Must
GEN-3
Run each generated test once and write only those that pass to generated-tests/pending/; failures are listed in the report.
Must
REP-1
Write a self-contained report/index.html: summary counts, site map, issues table filterable by type and severity, generated tests.
Must
REP-2
Link each issue to its screenshot and trace, viewable with npx playwright show-trace.
Must
REP-3
Write report/results.json with the same data, for CI and for diffing runs.
Must
CI-1
A GitHub Actions workflow starts the demo app, runs the tool and uploads the report as a build artifact.
Must
CI-2
Exit non-zero when issues at or above a configured severity are found.
Should
Non-functional requirements
A default run against the demo app must finish in under 10 minutes and cost under $0.50 in model calls; a cached re-run must cost $0.
ID
Requirement
Target
NF-1
Run time, default limits (depth 3, 50 pages, 10 forms)
≤ 10 min on a GitHub-hosted runner
NF-2
Model cost per default run, cold cache
≤ $0.50, with a hard maxLlmCalls cap (default 150)
NF-3
Model cost per re-run, unchanged app
$0 (100% cache hits)
NF-4
Safety
Never leaves allowed domains; destructive-action denylist on by default; refuses non-localhost targets unless --i-have-permission is passed
NF-5
Robustness
One page's crash, timeout or LLM error is logged as an issue and the run continues
NF-6
Reproducibility
Same config + same cache gives the same site map and issues; deterministic BFS order; LLM temperature 0
NF-7
Secrets
API keys only from env vars or GitHub secrets; never written to report, cache or traces
NF-8
Code quality
TypeScript strict mode, ESLint, unit tests for URL normalisation, issue grouping, cache and flow labelling
NF-9
Portability
Node 20+ on Linux, macOS and Windows; Chromium by default
NF-10
Docs
README with a 3-command quick start, a sample report screenshot and an architecture diagram
The cost target assumes a small, cheap model tier (for example GPT-4o-mini class or Gemini Flash class) and compact page snapshots; prices are checked when M4 starts.
Objectives and milestones
The project is done when all seven milestones below pass their acceptance checks against our own seeded-bug demo app. Each milestone ends with something runnable, so the project is still showable if work stops early.
Demo targets
• bug-zoo (we build it): a small Express or Next.js shop with signup, login, product list, cart and a fake checkout, plus 14 deliberately seeded bugs (10 page-level, 4 form-level) listed in a hidden answer key. This is how we measure detection honestly.
• OWASP Juice Shop, run locally in Docker: a realistic, intentionally vulnerable app that is legal to test and has signup, login, basket and checkout.
#
Milestone
Acceptance criteria
Resume bullet it backs
Rough effort
M0
Setup
Repo with TypeScript strict, ESLint, Vitest, Playwright installed; bug-zoo runs with one command; CI runs lint and unit tests
Tech stack
2–3 days
M1
Crawler
Maps ≥ 95% of bug-zoo's reachable pages, including menu-only and SPA routes; never exceeds depth, page or domain limits; denylisted buttons never clicked
Explores on its own; limits on depth, pages, domain
1 week
M2
Page checks
Detects ≥ 9 of 10 seeded page-level bugs (404 link, 500 page, failing API call, console error, slow page, axe violations); ≤ 2 false positives on bug-zoo
Broken links, server errors, API failures, console errors, slow loads, axe-core
1 week
M3
Report
report/index.html opens offline and shows site map, filterable issues, screenshot and trace per issue; results.json written
HTML report with site map, screenshots, traces
3–4 days
M4
LLM form probing
Agent drives forms through Playwright MCP with OpenAI and with Gemini; finds ≥ 3 of 4 seeded form bugs; a re-run with a warm cache makes 0 model calls
LLM via Playwright MCP, realistic and edge-case inputs; cached responses
1.5 weeks
M5
Test generation
Signup and checkout tests generated for bug-zoo and Juice Shop; each passes on the clean app and fails when its seeded regression is switched on
Key flows turned into reviewable Playwright tests
1 week
M6
CI and polish
GitHub Actions workflow runs a full crawl of bug-zoo on push and uploads the report; README with quick start, architecture diagram, sample report and a 2-minute demo video or GIF
Ran in GitHub Actions
3–4 days
Total is roughly 6 to 7 weeks part-time; the estimates are guesses to be corrected after M1.
Measurable success at the end
• ≥ 12 of 14 seeded bugs found, ≤ 3 false positives on bug-zoo.
• Default run ≤ 10 minutes and ≤ $0.50; warm-cache run $0.
• ≥ 2 generated tests per demo app that catch a real regression.
• A public repo, green CI badge, and a report link anyone can open.
Risks and open questions
The biggest risk is the LLM step: it is slow, non-deterministic and the easiest place to overspend, so it is built after the deterministic crawler and report already work.
Risk
Effect
Mitigation
LLM marks normal behaviour as a bug
Noisy report, weak demo
Temperature 0; model must quote evidence (status, message); measure false positives against bug-zoo's answer key
Model cost or rate limits
Slow or expensive runs in CI
Small model tier, maxLlmCalls cap, disk cache, CI runs on a warm cache committed as an artifact
Crawler loops on infinite pages (calendars, pagination, faceted search)
Budget spent on near-duplicate pages
URL pattern dedupe, per-pattern page cap, depth and page limits
Clicking something destructive
Data deleted, user logged out
Denylist on by default, run only on local or permitted apps
Generated tests are flaky
Suite nobody trusts
Role-based locators only, test must pass once before it is kept, human review folder
Playwright MCP tool names or flags change
Agent breaks after an update
Pin the @playwright/mcp version; read tool list at startup rather than hard-coding it
Scope creep
Project never finishes
Milestone order is fixed; stretch goals only after M6
Open questions
[ ] Tool name: keep "explorer" or pick a catchier repo name?
[ ] bug-zoo stack: plain Express with server-rendered pages (faster to build) or Next.js (closer to real apps, adds SPA routing)?
[ ] Default provider: Gemini (generous free tier) or OpenAI? Both are supported; this only sets the default and the CI secret.
[ ] Where will the public demo report live: GitHub Pages or only as a CI artifact?
[ ] Time budget per week, so the milestone estimates can become dates.