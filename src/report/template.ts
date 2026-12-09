import { createHash } from 'node:crypto';
import type { Issue, IssueType, PageRecord, RunResult, Severity } from '../core/types.js';
import { pagePath } from '../core/url.js';
import { CSS } from './style.js';
import { pageTree, type TreeNode } from './tree.js';

export interface RenderOptions {
  /** Source of client.js, inlined in a `<script>`. */
  client: string;
  /**
   * The report folder relative to the working directory, forward slashes (`report`), used in the
   * trace command; `''` when it is the working directory; undefined when it is outside it.
   */
  traceDir?: string;
}

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escape text for HTML element content and double-quoted attributes. */
export function esc(v: string | number | undefined): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c] ?? c);
}

/**
 * JSON for an inline `<script type="application/json">`: `<`, `>` and `&` become `\u` escapes, so
 * no `</script>` or `<!--` can end or confuse the block, and `JSON.parse` still returns the same
 * strings. U+2028/2029 are escaped too (they are line terminators in older JS parsers).
 */
export function safeJson(v: unknown): string {
  return JSON.stringify(v)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const ASSET = { png: /^assets\/[A-Za-z0-9._-]+\.png$/, zip: /^assets\/[A-Za-z0-9._-]+\.zip$/ };

/** An evidence path from results.json, or undefined unless it is a plain `assets/<file>.<ext>`. */
export function assetPath(p: unknown, ext: 'png' | 'zip'): string | undefined {
  return typeof p === 'string' && ASSET[ext].test(p) ? p : undefined;
}

/** The trace command shown in the report (never an absolute path). */
export function traceCommand(trace: string, traceDir: string | undefined): string {
  const prefix = traceDir ? `${traceDir}/` : '';
  return `npx playwright show-trace ${prefix}${trace}`;
}

const SEVERITIES: Severity[] = ['critical', 'major', 'minor'];
const TYPES: IssueType[] = [
  'http-error',
  'broken-link',
  'api-failure',
  'page-exception',
  'console-error',
  'slow-page',
  'a11y',
  'form-unexpected',
  'llm-error',
];
const KIND_ICON: Record<string, string> = {
  start: '⌂',
  link: '→',
  button: '▣',
  menu: '☰',
  tab: '⇥',
  spa: '⟳',
};

const hash = (s: string): string => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;

function safePath(url: string): string {
  try {
    return pagePath(url);
  } catch {
    return url;
  }
}

function statusClass(status: number): string {
  if (status >= 500) return 's5';
  if (status >= 400) return 's4';
  if (status >= 300) return 's3';
  return status >= 200 ? 's2' : 's0';
}

function duration(r: RunResult): string {
  const ms = Date.parse(r.finishedAt) - Date.parse(r.startedAt);
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

/** Read a nested value from the secrets-free config summary. */
function cfg(r: RunResult, section: string, key: string): unknown {
  const s = r.configSummary[section];
  return s && typeof s === 'object' ? (s as Record<string, unknown>)[key] : undefined;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

function header(r: RunResult): string {
  const llm =
    r.llm.calls === 0 && r.llm.cacheHits === 0
      ? 'not used'
      : `${r.llm.calls} calls · ${r.llm.cacheHits} cache hits · est. $${r.llm.estCostUsd.toFixed(4)}`;
  const facts: [string, string][] = [
    ['Started', r.startedAt],
    ['Duration', duration(r)],
    ['Pages', String(r.pages.length)],
    ['LLM', llm],
  ];
  if (r.blocked?.length) facts.push(['Blocked by scope', plural(r.blocked.length, 'request')]);
  // A run with --no-forms (or without an API key) is a page-checks-only report: say so up front.
  const notice =
    cfg(r, 'forms', 'enabled') === false
      ? '\n<p class="notice">No form probing in this run: page checks only.</p>'
      : '';
  return `<header class="top">
<h1>Exploratory test report</h1>
<p class="base"><code>${esc(r.baseURL)}</code> <span class="pill stop-${esc(r.stopReason)}">stop: ${esc(r.stopReason)}</span></p>
<dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>${notice}
</header>`;
}

function cards(r: RunResult): string {
  const card = (attr: string, n: number, label: string, cls = ''): string =>
    `<button type="button" class="card ${cls}" ${attr}><span class="n">${n}</span><span class="l">${esc(label)}</span></button>`;
  const bySev = SEVERITIES.map((s) =>
    card(`data-sev="${s}"`, r.issues.filter((i) => i.severity === s).length, s, `sev-${s}`),
  );
  const byType = TYPES.map((t) => [t, r.issues.filter((i) => i.type === t).length] as const)
    .filter(([, n]) => n > 0)
    .map(([t, n]) => card(`data-type="${t}"`, n, t, 'type'));
  return `<section id="summary" aria-label="Summary">
<div class="cards">${card('data-all=""', r.issues.length, 'issues', 'total')}${bySev.join('')}</div>
<div class="cards types">${byType.join('')}</div>
</section>`;
}

function siteMap(r: RunResult): string {
  const node = (n: TreeNode): string => {
    const p = n.page;
    const kind = p.reachedBy.kind;
    const issues = p.issueIds.length;
    const label =
      `<span class="kind" title="${esc(`${kind}: ${p.reachedBy.label}`)}">${esc(KIND_ICON[kind] ?? '•')}</span>` +
      `<button type="button" class="pf" data-page="${esc(p.id)}" title="${esc(`Show issues on ${p.title || safePath(p.url)}`)}">${esc(safePath(p.url))}</button>` +
      `<span class="pill ${statusClass(p.status)}">${esc(p.status)}</span>` +
      (issues ? `<span class="badge">${plural(issues, 'issue')}</span>` : '');
    if (!n.children.length) return `<li><div class="node">${label}</div></li>`;
    return `<li><details open><summary><span class="node">${label}</span></summary><ul>${n.children.map(node).join('')}</ul></details></li>`;
  };
  const body = r.pages.length
    ? `<ul class="tree">${pageTree(r.pages).map(node).join('')}</ul>`
    : '<p class="empty">No pages were crawled.</p>';
  return `<section id="sitemap"><div class="h2row"><h2>Site map <small>${plural(r.pages.length, 'page')}</small></h2>
<span><button type="button" id="tree-expand" class="link">Expand all</button> · <button type="button" id="tree-collapse" class="link">Collapse all</button></span></div>
${body}</section>`;
}

function issueRow(i: Issue, pages: Map<string, PageRecord>, o: RenderOptions): string {
  const ps = i.pageIds.map((id) => pages.get(id)).filter((p): p is PageRecord => !!p);
  const paths = ps.map((p) => safePath(p.url));
  const first = paths[0] ?? '—';
  const more = paths.length > 1 ? ` <span class="more">+${paths.length - 1}</span>` : '';
  const text = [i.title, i.message, i.type, ...paths].join(' ').toLowerCase();
  const shot = assetPath(i.screenshot, 'png');
  const trace = assetPath(i.trace, 'zip');
  const cmd = trace ? traceCommand(trace, o.traceDir) : '';
  const evidence = JSON.stringify(i.evidence, null, 2);
  return `<tbody class="issue" data-sev="${esc(i.severity)}" data-type="${esc(i.type)}" data-pages="${esc(i.pageIds.join(' '))}" data-text="${esc(text)}">
<tr class="row"><td><span class="pill sev-${esc(i.severity)}">${esc(i.severity)}</span></td><td class="type">${esc(i.type)}</td>
<td><button type="button" class="toggle" aria-expanded="false" aria-controls="d-${esc(i.id)}">${esc(i.title)}</button></td>
<td class="pages"><code>${esc(first)}</code>${more}</td><td class="num">${esc(i.occurrences)}</td></tr>
<tr class="detail" id="d-${esc(i.id)}" hidden><td colspan="5"><div class="detail-grid">
<div class="info"><p class="msg">${esc(i.message)}</p>
<h4>Evidence</h4><pre>${esc(evidence)}</pre>
<h4>Affected pages (${ps.length})</h4><ul class="plist">${ps.map((p) => `<li><code>${esc(safePath(p.url))}</code> <span class="pill ${statusClass(p.status)}">${esc(p.status)}</span> <span class="muted">${esc(p.title)}</span></li>`).join('')}</ul></div>
<div class="media">${
    shot
      ? `<button type="button" class="thumb" title="Enlarge screenshot"><img src="${esc(shot)}" alt="${esc(`Screenshot: ${first}`)}" loading="lazy"></button>`
      : '<p class="muted">No screenshot.</p>'
  }${
    trace
      ? `<h4>Trace</h4><div class="cmd"><input readonly id="t-${esc(i.id)}" value="${esc(cmd)}" aria-label="Trace command"><button type="button" class="copy" data-copy="t-${esc(i.id)}">Copy</button></div>
${o.traceDir === undefined ? '<p class="muted">Run from the report folder.</p>' : ''}<p><a href="${esc(trace)}" download>Download trace</a></p>`
      : ''
  }</div></div></td></tr>
</tbody>`;
}

function issuesSection(r: RunResult, o: RenderOptions): string {
  const pages = new Map(r.pages.map((p) => [p.id, p]));
  const types = TYPES.filter((t) => r.issues.some((i) => i.type === t));
  const options = (all: string, vals: string[]): string =>
    `<option value="">${esc(all)}</option>${vals.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('')}`;
  return `<section id="issues"><h2>Issues</h2>
<div class="filters" role="search">
<label>Severity <select id="f-sev">${options('All', SEVERITIES)}</select></label>
<label>Type <select id="f-type">${options('All', types)}</select></label>
<label class="grow">Search <input type="search" id="f-q" placeholder="title, message or path"></label>
<span id="f-page" class="chip" hidden>Page: <code id="f-page-label"></code> <button type="button" id="f-page-clear" aria-label="Clear page filter">×</button></span>
</div>
<p id="count" class="muted" aria-live="polite">Showing ${r.issues.length} of ${r.issues.length} issues</p>
<table class="issues"><thead><tr><th>Severity</th><th>Type</th><th>Title</th><th>Page(s)</th><th class="num">Occurrences</th></tr></thead>
${r.issues.map((i) => issueRow(i, pages, o)).join('\n')}
</table>
<p id="no-issues" class="empty"${r.issues.length ? ' hidden' : ''}>No issues match.</p>
</section>`;
}

function formsSection(r: RunResult): string {
  const formsOn = cfg(r, 'forms', 'enabled') === true;
  if (!r.forms.length) {
    const text = formsOn
      ? 'No forms were probed in this run.'
      : 'Form probing was off for this run (--no-forms).';
    return `<section id="forms"><h2>Forms</h2><p class="empty">${esc(text)}</p></section>`;
  }
  const all = r.forms.flatMap((f) => f.results);
  const count = (v: string) => all.filter((x) => x.verdict === v).length;
  const summary =
    `${plural(r.forms.length, 'form')} · ${plural(all.length, 'input set')} · ` +
    `${count('unexpected')} unexpected · ${count('error')} errors`;
  const form = (f: RunResult['forms'][number]): string => {
    let where = f.url;
    try {
      where = new URL(f.url).pathname;
    } catch {
      // keep the raw URL
    }
    const kind = (set: string) => f.plan?.sets.find((x) => x.name === set)?.kind ?? '';
    const bad = f.results.filter((x) => x.verdict === 'unexpected').length;
    const rows = f.results
      .map(
        (x) =>
          `<tr class="v-${esc(x.verdict)}"><td>${esc(x.set)}</td><td>${esc(kind(x.set))}</td>` +
          `<td>${esc(x.verdict)}</td><td>${esc(x.category ?? '')}</td><td>${esc(x.reason)}` +
          (x.evidenceQuote ? `<br><q>${esc(x.evidenceQuote)}</q>` : '') +
          `</td></tr>`,
      )
      .join('\n');
    const head = `<code>${esc(where)}</code> ${esc(f.purpose ?? 'not probed')} · ${plural(f.results.length, 'set')}${bad ? ` · ${bad} unexpected` : ''}`;
    const body = f.results.length
      ? `<table class="issues"><thead><tr><th>Set</th><th>Kind</th><th>Verdict</th><th>Category</th><th>Reason</th></tr></thead>\n${rows}\n</table>`
      : '<p class="empty">No input sets were run for this form.</p>';
    return `<details class="form"${bad ? ' open' : ''}><summary>${head}</summary>\n${body}\n<p class="muted">${plural(f.actionLog.length, 'browser action')} recorded.</p></details>`;
  };
  return `<section id="forms"><h2>Forms</h2><p class="muted">${esc(summary)}</p>\n${r.forms.map(form).join('\n')}\n</section>`;
}

function testsSection(r: RunResult): string {
  const formsOn = cfg(r, 'forms', 'enabled') === true;
  const testsOn = cfg(r, 'tests', 'enabled') === true;
  if (!r.flows.length) {
    const text =
      testsOn && formsOn
        ? 'No tests were generated in this run.'
        : 'Test generation did not run (it needs form probing).';
    return `<section id="tests"><h2>Generated tests</h2><p class="empty">${esc(text)}</p></section>`;
  }
  const all = r.flows.flatMap((f) => f.tests ?? []);
  const verified = r.flows.filter((f) => f.verified).length;
  const kept = all.filter((t) => t.ok).length;
  const summary =
    `${plural(r.flows.length, 'flow')} · ${verified} verified · ${plural(kept, 'test')} kept · ` +
    `${all.length - kept} dropped`;
  const flow = (f: RunResult['flows'][number]): string => {
    const tests = f.tests ?? [];
    const dropped = tests.filter((t) => !t.ok).length;
    const head =
      `<strong>${esc(f.kind)}</strong> ${f.verified ? '✓ verified' : '✗ not verified'} · ` +
      (f.verified ? `<code>${esc(f.testFile ?? '')}</code> · ` : `${esc(f.failReason ?? '')} · `) +
      `${plural(tests.length - dropped, 'test')} kept${dropped ? ` · ${dropped} dropped` : ''}`;
    const rows = tests
      .map(
        (t) =>
          `<tr class="v-${t.ok ? 'expected' : 'unexpected'}"><td>${esc(t.name)}` +
          (t.derived ? ' <span class="badge">derived</span>' : '') +
          `</td><td>${t.ok ? 'kept' : 'dropped'}</td><td>${esc(t.error ?? '')}</td></tr>`,
      )
      .join('\n');
    const table = tests.length
      ? `<table class="issues"><thead><tr><th>Test</th><th>Result</th><th>Error</th></tr></thead>\n${rows}\n</table>`
      : '';
    const notes = f.notes?.length
      ? `<p class="muted">Input sets without a test:</p><ul>${f.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`
      : '';
    const code = f.code
      ? `<details><summary>Generated code (not written to disk)</summary><pre><code>${esc(f.code)}</code></pre></details>`
      : '';
    const open = !f.verified || dropped > 0 ? ' open' : '';
    return `<details class="form"${open}><summary>${head}</summary>\n${table}${notes}${code}</details>`;
  };
  return `<section id="tests"><h2>Generated tests</h2><p class="muted">${esc(summary)}</p>\n${r.flows.map(flow).join('\n')}\n</section>`;
}

function placeholders(r: RunResult): string {
  return `${formsSection(r)}
${testsSection(r)}`;
}

/** The whole report as one HTML document. Every page or LLM string goes through `esc()`. */
export function renderReport(r: RunResult, o: RenderOptions): string {
  if (/<\/script/i.test(o.client)) throw new Error('client.js must not contain "</script"');
  const csp = [
    "default-src 'none'",
    `script-src ${hash(o.client)}`,
    `style-src ${hash(CSS)}`,
    "img-src 'self' file:",
  ].join('; ');
  let host = r.baseURL;
  try {
    host = new URL(r.baseURL).host;
  } catch {
    // keep the raw base URL
  }
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${esc(csp)}">
<meta name="referrer" content="no-referrer">
<title>Explorer report · ${esc(host)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
${header(r)}
${cards(r)}
<div class="cols">
${siteMap(r)}
${issuesSection(r, o)}
</div>
${placeholders(r)}
<footer class="muted">results.json version ${esc(r.version)} · <a href="results.json">results.json</a> · generated by explorer</footer>
</main>
<dialog id="lightbox" aria-label="Screenshot"><button type="button" id="lightbox-close" aria-label="Close">×</button><img id="lightbox-img" alt=""></dialog>
<script type="application/json" id="data">${safeJson(r)}</script>
<script>${o.client}</script>
</body>
</html>
`;
}
