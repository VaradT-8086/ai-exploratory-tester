import { describe, expect, it } from 'vitest';
import {
  assetPath,
  esc,
  renderReport,
  safeJson,
  traceCommand,
} from '../../../src/report/template.js';
import { fixtureResult } from '../../fixtures/report/result.js';

const CLIENT = 'console.log("client")';
const render = (traceDir: string | undefined = 'report', r = fixtureResult()) =>
  renderReport(r, { client: CLIENT, traceDir });
const renderOutsideCwd = () => renderReport(fixtureResult(), { client: CLIENT });

/** The content of `<script type="application/json" id="data">`. */
const dataBlock = (html: string): string =>
  /<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';

const section = (html: string, id: string): string =>
  new RegExp(`<section id="${id}"[\\s\\S]*?</section>`).exec(html)?.[0] ?? '';

describe('esc', () => {
  it('escapes the five HTML-special characters', () => {
    expect(esc(`<a href="x" title='y'>&amp;</a>`)).toBe(
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;amp;&lt;/a&gt;',
    );
  });
  it('leaves plain text, numbers and empty values alone', () => {
    expect(esc('/products/1 → 500')).toBe('/products/1 → 500');
    expect(esc(404)).toBe('404');
    expect(esc(undefined)).toBe('');
  });
});

describe('safeJson', () => {
  it('cannot close or comment out the script block, and parses back unchanged', () => {
    const v = { s: `</script><!-- <script> & \u2028\u2029 >` };
    const out = safeJson(v);
    expect(out).not.toMatch(/[<>&\u2028\u2029]/);
    expect(JSON.parse(out)).toEqual(v);
  });
});

describe('assetPath / traceCommand', () => {
  it('accepts only plain assets/<file> paths with the right extension', () => {
    expect(assetPath('assets/abc123.png', 'png')).toBe('assets/abc123.png');
    expect(assetPath('assets/abc123.zip', 'zip')).toBe('assets/abc123.zip');
    for (const bad of [
      'javascript:alert(1)',
      '../x.png',
      'assets/../x.png',
      '/home/u/assets/x.png',
      'assets/sub/x.png',
      'assets/x.png?<',
      'assets/x.zip',
      'C:\\assets\\x.png',
      42,
      undefined,
    ]) {
      expect(assetPath(bad, 'png')).toBeUndefined();
    }
  });
  it('builds a relative trace command', () => {
    expect(traceCommand('assets/a.zip', 'report')).toBe(
      'npx playwright show-trace report/assets/a.zip',
    );
    expect(traceCommand('assets/a.zip', '')).toBe('npx playwright show-trace assets/a.zip');
    expect(traceCommand('assets/a.zip', undefined)).toBe('npx playwright show-trace assets/a.zip');
  });
});

describe('renderReport', () => {
  it('escapes page and issue text: only our own two script elements exist', () => {
    const html = render();
    expect(html.match(/<script/g)).toHaveLength(2);
    expect(html).not.toContain('window.__xss = 1</script>');
    expect(html).not.toContain('<img>');
    expect(html).toContain('&lt;script&gt;window.__xss = 1&lt;/script&gt;&quot;&#39;&amp;');
  });

  it('labels a run without form probing, and only such a run', () => {
    const notice = 'No form probing in this run: page checks only.';
    const off = fixtureResult();
    off.configSummary = { ...off.configSummary, forms: { enabled: false, maxForms: 10 } };
    expect(render('report', off)).toContain(`<p class="notice">${notice}</p>`);
    const on = fixtureResult();
    on.configSummary = { ...on.configSummary, forms: { enabled: true, maxForms: 10 } };
    expect(render('report', on)).not.toContain(notice);
  });

  it('shows how many requests were blocked by scope, when any were', () => {
    const r = fixtureResult();
    expect(render('report', r)).not.toContain('Blocked by scope');
    r.blocked = [
      {
        pageId: 'p',
        url: 'https://github.com/x',
        resourceType: 'document',
        reason: 'blocked by scope',
      },
    ];
    expect(render('report', r)).toContain('<dt>Blocked by scope</dt><dd>1 request</dd>');
  });

  it('inlines the whole result as JSON that round-trips, with no </script> inside', () => {
    const r = fixtureResult();
    const block = dataBlock(render('report', r));
    expect(block).not.toMatch(/<\/script|<!--|</i);
    expect(JSON.parse(block)).toEqual(r);
  });

  it('drops screenshot and trace paths that are not plain assets/ files', () => {
    const html = render();
    // The hostile values survive only as escaped text (evidence, data block), never as URLs.
    expect(html).not.toMatch(/(src|href|value)="[^"]*(javascript:|\/home\/)/);
    expect(html.match(/<img [^>]*src=/g)).toHaveLength(1);
    expect(html).toContain('src="assets/prod.png"');
    expect(html).toContain('value="npx playwright show-trace report/assets/prod.zip"');
    expect(html).toContain('href="assets/prod.zip"');
  });

  it('tells the reader where to run the trace command when the report is outside cwd', () => {
    const html = renderOutsideCwd();
    expect(html).toContain('value="npx playwright show-trace assets/prod.zip"');
    expect(html).toContain('Run from the report folder.');
  });

  it('pins the client script and stylesheet with CSP hashes', () => {
    const html = render();
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? '';
    expect(csp).toMatch(/default-src &#39;none&#39;/);
    expect(csp).toMatch(/script-src &#39;sha256-[A-Za-z0-9+/=]+&#39;/);
    expect(csp).not.toContain('unsafe-inline');
    expect(html).toContain(`<script>${CLIENT}</script>`);
  });

  it('refuses a client script that could close its own element', () => {
    expect(() =>
      renderReport(fixtureResult(), { client: 'x="</script>"', traceDir: 'report' }),
    ).toThrow(/must not contain/);
  });

  it('nests the site map by parentId with status pills and issue badges', () => {
    const map = section(render(), 'sitemap');
    expect(map).toContain('4 pages');
    // /products/1 sits inside /products' <details>.
    expect(map).toMatch(/data-page="prod"[\s\S]*<ul>[\s\S]*data-page="p1"/);
    expect(map).toContain('<span class="pill s5">500</span>');
    expect(map).toContain('<span class="badge">2 issues</span>');
  });

  it('renders one filterable tbody per issue, worst first, with page ids and search text', () => {
    const html = render();
    const bodies = html.match(/<tbody class="issue"[^>]*>/g) ?? [];
    expect(bodies).toHaveLength(3);
    expect(bodies[0]).toContain('data-sev="critical" data-type="api-failure"');
    expect(bodies[0]).toContain('data-pages="prod p1"');
    expect(bodies[0]).toContain('data-text="api get /api/reviews/1 → 500');
    expect(html).toContain('Showing 3 of 3 issues');
  });

  it('shows the run facts in the header', () => {
    const html = render();
    expect(html).toContain('<code>http://localhost:3000/</code>');
    expect(html).toContain('stop: done');
    expect(html).toContain('<dd>42.4 s</dd>');
    expect(html).toContain('<dd>not used</dd>');
  });

  it('shows LLM usage once there is any', () => {
    const r = fixtureResult();
    r.llm = { calls: 12, cacheHits: 3, inputTokens: 1, outputTokens: 1, estCostUsd: 0.0123 };
    expect(render('report', r)).toContain('12 calls · 3 cache hits · est. $0.0123');
  });

  it('renders placeholders for forms and generated tests', () => {
    const html = render();
    expect(section(html, 'forms')).toContain('Form probing was off for this run (--no-forms).');
    expect(section(html, 'tests')).toContain('Test generation did not run');
  });

  it('renders probed forms with one row per input set, escaping page and LLM text', () => {
    const r = fixtureResult();
    r.forms = [
      {
        id: 'f1',
        pageId: r.pages[0]?.id ?? 'p',
        url: 'http://localhost:3000/contact',
        purpose: 'Send a <message>',
        fields: [],
        plan: {
          purpose: 'Send a <message>',
          sets: [
            { name: 'valid', kind: 'realistic', values: {} },
            { name: 'emoji', kind: 'edge', values: {} },
            { name: 'letters', kind: 'edge', values: {} },
          ],
        },
        actionLog: [
          { tool: 'browser_navigate', args: {}, ok: true, summary: '', ms: 1 },
          { tool: 'browser_click', args: {}, ok: true, summary: '', ms: 1 },
        ],
        results: [
          {
            set: 'valid',
            verdict: 'expected',
            category: 'ok',
            reason: 'Accepted.',
            evidence: { consoleErrors: [], failedRequests: [] },
          },
          {
            set: 'emoji',
            verdict: 'unexpected',
            category: 'crash',
            reason: 'Server error.',
            evidenceQuote: '[POST] /api/contact => [500] <b>',
            evidence: { consoleErrors: [], failedRequests: [] },
          },
          {
            set: 'letters',
            verdict: 'error',
            reason: 'replay stopped',
            evidence: { consoleErrors: [], failedRequests: [] },
          },
        ],
      },
    ];
    const html = section(render('report', r), 'forms');
    expect(html).toContain('1 form · 3 input sets · 1 unexpected · 1 errors');
    expect(html).toContain('<code>/contact</code> Send a &lt;message&gt; · 3 sets · 1 unexpected');
    expect(html).toContain('<details class="form" open>');
    expect(html).toContain('<td>emoji</td><td>edge</td><td>unexpected</td><td>crash</td>');
    expect(html).toContain('<q>[POST] /api/contact =&gt; [500] &lt;b&gt;</q>');
    expect(html).toContain('2 browser actions recorded.');
    expect(html).not.toContain('<b>');
  });

  it('handles an empty run', () => {
    const r = fixtureResult();
    r.pages = [];
    r.issues = [];
    const html = render('report', r);
    expect(html).toContain('No pages were crawled.');
    expect(html).toContain('Showing 0 of 0 issues');
    expect(html).toMatch(/<p id="no-issues" class="empty">/);
  });

  it('summary section snapshot', () => {
    expect(section(render(), 'summary')).toMatchSnapshot();
  });
});

describe('Generated tests section', () => {
  it('lists every test by name, kept or dropped with its error, tags derived ones, escapes all', () => {
    const r = fixtureResult();
    r.flows = [
      {
        kind: 'signup',
        formIds: ['f1'],
        startUrl: 'http://localhost:3000/signup',
        verified: true,
        testFile: 'generated-tests/pending/bug-zoo/signup.spec.ts',
        tests: [
          { name: 'signup: realistic → shows "Welcome"', ok: true },
          { name: 'signup: only Password empty (derived) → shows "x"', ok: true, derived: true },
          { name: 'signup: <b>emoji</b>', ok: false, error: 'Timed out <5000ms>' },
        ],
        notes: ['"very long name" on /signup: judged unexpected (crash)'],
      },
      {
        kind: 'search',
        formIds: ['f2'],
        startUrl: 'http://localhost:3000/search',
        verified: false,
        failReason: 'the happy path failed: boom',
        code: "test('x', async () => { '<script>' });",
        tests: [{ name: 'search: realistic', ok: false, error: 'boom' }],
      },
    ];
    const html = section(render('report', r), 'tests');
    expect(html).toContain('2 flows · 1 verified · 2 tests kept · 2 dropped');
    expect(html).toContain('<code>generated-tests/pending/bug-zoo/signup.spec.ts</code>');
    expect(html).toContain(
      'only Password empty (derived) → shows &quot;x&quot; <span class="badge">derived</span>',
    );
    expect(html).toContain(
      'signup: &lt;b&gt;emoji&lt;/b&gt;</td><td>dropped</td><td>Timed out &lt;5000ms&gt;',
    );
    expect(html).toContain('judged unexpected (crash)');
    expect(html).toContain('✗ not verified');
    expect(html).toContain('the happy path failed: boom');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
  });

  it('without flows it says why', () => {
    expect(section(render(), 'tests')).toContain('<p class="empty">');
  });
});
