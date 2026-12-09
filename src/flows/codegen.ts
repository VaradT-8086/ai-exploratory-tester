import type { Flow, FormRecord, FormResult, InputSet, McpCall } from '../core/types.js';
import { deriveTemplate } from '../agent/act.js';
import { keyFor, locatorOf, substitute } from '../agent/replay.js';

/** The fixed strong password signup tests use instead of the plan's realistic one (M-11). */
export const TEST_PASSWORD = 'Explorer-Test-Pass-1!';

/** One generated test case: its name, where its inputs came from, and the body lines. */
export interface GenCase {
  name: string;
  derived: boolean;
  /** The flow's happy path (its realistic set). Verification requires it to pass. */
  happy?: boolean;
  /** Path of the form under test. */
  form: string;
  set: string;
  values: Record<string, string>;
  body: string[];
}

export type CasesResult = { cases: GenCase[]; notes: string[] } | { skip: string };

// ---------------------------------------------------------------------------------------------
// Literals

const hex4 = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
const isControl = (c: string) => {
  const n = c.charCodeAt(0);
  return n < 0x20 || n === 0x7f || n === 0x2028 || n === 0x2029;
};
/** Control characters and line separators as `\uXXXX`, valid in string and regex literals. */
const escapeControls = (s: string) => [...s].map((c) => (isControl(c) ? hex4(c) : c)).join('');

/** A single-quoted JS string literal for any text (quotes, backslashes, control characters). */
export function lit(s: string): string {
  return `'${escapeControls(s.replace(/\\/g, '\\\\').replace(/'/g, "\\'"))}'`;
}

const RX_SPECIAL = /[.*+?^${}()|[\]\\/]/g;

/** A regex literal matching `s`, with every run of digits generalised to `\d+`. */
export function rx(s: string, anchorEnd = false): string {
  const src = escapeControls(
    s
      .split(/\d+/)
      .map((part) => part.replace(RX_SPECIAL, '\\$&'))
      .join('\\d+'),
  );
  return `/${src}${anchorEnd ? '$' : ''}/`;
}

// ---------------------------------------------------------------------------------------------
// Locators

const STR = String.raw`'(?:[^'\\]|\\.)*'`;
const GETBY = new RegExp(
  String.raw`^(getByRole|getByLabel|getByPlaceholder|getByText|getByTestId|getByAltText|getByTitle)\((${STR})(?:,\s*\{([^{}]*)\})?\)`,
);
const OPTION = new RegExp(String.raw`\s*(\w+):\s*(${STR}|true|false|\d+)\s*(?:,|$)`, 'y');

/** The value of a single-quoted literal as Playwright writes it. */
export function unquote(q: string): string {
  const s = q.slice(1, -1);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i] as string;
    if (c !== '\\') {
      out += c;
      continue;
    }
    const n = s[++i] ?? '';
    const simple: Record<string, string> = {
      n: '\n',
      r: '\r',
      t: '\t',
      b: '\b',
      f: '\f',
      v: '\v',
      0: '\0',
    };
    if (n in simple) out += simple[n];
    else if (n === 'u' && s[i + 1] === '{') {
      const end = s.indexOf('}', i);
      out += String.fromCodePoint(parseInt(s.slice(i + 2, end), 16));
      i = end;
    } else if (n === 'u') {
      out += String.fromCharCode(parseInt(s.slice(i + 1, i + 5), 16));
      i += 4;
    } else if (n === 'x') {
      out += String.fromCharCode(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else out += n;
  }
  return out;
}

/**
 * Re-emits a recorded Playwright locator built only from `getBy*` calls (chained allowed), with
 * our own literals. Undefined for CSS/XPath (`locator(…)`), `nth()`, `first()`, `last()`, regex
 * names or anything it can't parse: generated code never uses those (M-11).
 */
export function safeLocator(src: string | undefined): string | undefined {
  if (!src) return undefined;
  const parts: string[] = [];
  let rest = src.trim();
  while (rest.length > 0) {
    const m = GETBY.exec(rest);
    if (!m) return undefined;
    const [all, fn, arg, opts] = m as unknown as [string, string, string, string | undefined];
    let emitted = `${fn}(${lit(unquote(arg))}`;
    if (opts !== undefined && opts.trim() !== '') {
      OPTION.lastIndex = 0;
      const pairs: string[] = [];
      let consumed = 0;
      for (let o = OPTION.exec(opts); o; o = OPTION.exec(opts)) {
        const [, key, value] = o as unknown as [string, string, string];
        if (
          !/^(name|exact|level|checked|pressed|selected|expanded|disabled|includeHidden)$/.test(key)
        )
          return undefined;
        pairs.push(`${key}: ${value.startsWith("'") ? lit(unquote(value)) : value}`);
        consumed = OPTION.lastIndex;
      }
      if (opts.slice(consumed).trim() !== '') return undefined;
      emitted += `, { ${pairs.join(', ')} }`;
    }
    parts.push(`${emitted})`);
    rest = rest.slice(all.length);
    if (rest.startsWith('.')) rest = rest.slice(1);
    else if (rest.length > 0) return undefined;
  }
  return parts.length > 0 ? `page.${parts.join('.')}` : undefined;
}

// ---------------------------------------------------------------------------------------------
// Outcomes

/** Path, query and hash route of a URL (relative to the form's URL). */
export function routeOf(url: string, base?: string): string {
  const u = new URL(url, base);
  return `${u.pathname}${u.search}${u.hash}`;
}

export type Outcome =
  { kind: 'url'; route: string } | { kind: 'text'; role: 'status' | 'alert'; text: string };

const STATUS_LINE = /^- (status|alert)(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*: (.+)$/;

/** The text of a YAML scalar from the snapshot (`"quoted"`, `'quoted'` or plain). */
function yamlText(v: string): string {
  const t = v.trim();
  if (t.startsWith('"')) {
    try {
      return String(JSON.parse(t));
    } catch {
      return t.slice(1, -1);
    }
  }
  if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  return t;
}

/**
 * What a submit led to, as an assertion target: a URL change, else the first status/alert
 * message in the post-submit excerpt (the part before `---`). Undefined when neither exists.
 */
export function outcomeOf(form: Pick<FormRecord, 'url'>, result: FormResult): Outcome | undefined {
  const after = result.evidence.url;
  if (after) {
    const route = routeOf(after, form.url);
    if (route !== routeOf(form.url)) return { kind: 'url', route };
  }
  // The excerpt starts with the page's status/alert messages and a `---` line only when there
  // are any (agent/evidence.ts); without the separator it is the form region alone.
  const excerpt = result.evidence.snapshotExcerpt ?? '';
  const sep = excerpt.indexOf('\n---\n');
  const head = sep >= 0 ? excerpt.slice(0, sep) : '';
  for (const line of head.split('\n')) {
    const m = STATUS_LINE.exec(line.trim());
    if (!m) continue;
    const text = yamlText(m[2] ?? '');
    if (text) return { kind: 'text', role: m[1] as 'status' | 'alert', text };
  }
  return undefined;
}

const short = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function describeOutcome(o: Outcome): string {
  return o.kind === 'url' ? `goes to ${short(o.route)}` : `shows "${short(o.text)}"`;
}

/** The assertion lines for an outcome (scoped to the status/alert element, digits generalised). */
export function assertion(o: Outcome): string {
  if (o.kind === 'url') return `await expect(page).toHaveURL(${rx(o.route, true)});`;
  const target = /\d/.test(o.text) ? rx(o.text) : lit(o.text);
  return `await expect(page.getByRole(${lit(o.role)})).toContainText(${target});`;
}

// ---------------------------------------------------------------------------------------------
// Steps

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface ValueCtx {
  /** Signup flows: unique emails and the fixed test password. */
  signup: boolean;
  /** The realistic set's password value (replaced by TEST_PASSWORD wherever it appears). */
  password?: string;
  /** The test's number, for unique emails. */
  n: number;
}

function valueExpr(raw: string, ctx: ValueCtx): string {
  if (ctx.signup && EMAIL.test(raw)) return `uniqueEmail(${ctx.n})`;
  if (ctx.signup && ctx.password !== undefined && raw === ctx.password) return 'PASSWORD';
  return lit(raw);
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The locator for a recorded call: its code line if it is role/label based, else by label. */
function locatorFor(line: string | undefined, label: string | undefined): string | undefined {
  const fromCode = line === undefined ? undefined : safeLocator(locatorOf(line));
  return fromCode ?? (label ? `page.getByLabel(${lit(label)})` : undefined);
}

/** The test lines for one form with one input set: goto, the template's calls with the set's values. */
export function formSteps(
  form: FormRecord,
  template: readonly McpCall[],
  realistic: InputSet,
  set: InputSet,
  ctx: ValueCtx,
): string[] | { skip: string } {
  const out = [`await page.goto(${lit(routeOf(form.url))});`];
  for (const step of template) {
    const code = step.code ?? [];
    const value = (name: string | undefined, recorded: string) =>
      valueExpr(substitute(name, recorded, realistic, set), ctx);
    switch (step.tool) {
      case 'browser_fill_form': {
        const fields = Array.isArray(step.args.fields)
          ? (step.args.fields as Record<string, unknown>[])
          : [];
        const paired = code.length === fields.length;
        for (const [i, f] of fields.entries()) {
          const name = str(f.name) ?? str(f.element);
          const loc = locatorFor(paired ? code[i] : undefined, name);
          if (!loc) return { skip: `field ${i + 1} of ${routeOf(form.url)} has no role or label` };
          const recorded = str(f.value) ?? '';
          const type = str(f.type);
          if (type === 'checkbox') {
            const v = substitute(name, recorded, realistic, set);
            out.push(`await ${loc}.setChecked(${v === 'true' ? 'true' : 'false'});`);
          } else if (type === 'radio') out.push(`await ${loc}.check();`);
          else if (type === 'combobox')
            out.push(`await ${loc}.selectOption(${value(name, recorded)});`);
          else out.push(`await ${loc}.fill(${value(name, recorded)});`);
        }
        break;
      }
      case 'browser_type': {
        const element = str(step.args.element);
        const loc = locatorFor(code[0], element);
        if (!loc) return { skip: `typing into "${element ?? '?'}" has no role or label` };
        out.push(`await ${loc}.fill(${value(element, str(step.args.text) ?? '')});`);
        if (step.args.submit === true) out.push(`await ${loc}.press('Enter');`);
        break;
      }
      case 'browser_select_option': {
        const element = str(step.args.element);
        const loc = locatorFor(code[0], element);
        if (!loc) return { skip: `select "${element ?? '?'}" has no role or label` };
        const values = Array.isArray(step.args.values) ? step.args.values.map(String) : [];
        const arg =
          values.length === 1
            ? value(element, values[0] ?? '')
            : `[${values.map((v) => lit(v)).join(', ')}]`;
        out.push(`await ${loc}.selectOption(${arg});`);
        break;
      }
      case 'browser_click': {
        const loc = code[0] === undefined ? undefined : safeLocator(locatorOf(code[0]));
        if (!loc) {
          return { skip: `click "${str(step.args.element) ?? '?'}" has no role locator` };
        }
        out.push(`await ${loc}.click();`);
        break;
      }
      case 'browser_press_key':
        out.push(`await page.keyboard.press(${lit(str(step.args.key) ?? 'Enter')});`);
        break;
      default:
        return { skip: `unsupported call ${step.tool}` };
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Cases

interface Probed {
  form: FormRecord;
  template: McpCall[];
  realistic: InputSet;
  edges: InputSet[];
}

function probed(form: FormRecord): Probed | { skip: string } {
  const where = routeOf(form.url);
  const sets = form.plan?.sets ?? [];
  const realistic = sets.find((s) => s.kind === 'realistic');
  if (!realistic) return { skip: `${where} has no plan` };
  const { template } = deriveTemplate(form.actionLog);
  if (template.length === 0) return { skip: `${where}: the agent never submitted the form` };
  return { form, template, realistic, edges: sets.filter((s) => s.kind === 'edge') };
}

const resultFor = (form: FormRecord, set: InputSet) => form.results.find((r) => r.set === set.name);

const sameValues = (a: Record<string, string>, b: Record<string, string>) => {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
};

/**
 * The text the form shows when it rejects input: the most common status/alert text among the
 * edge sets judged expected that got a 4xx answer without leaving the page. Undefined if none.
 */
export function rejectionOf(p: Probed): Outcome | undefined {
  const counts = new Map<string, { o: Outcome; n: number }>();
  for (const set of p.edges) {
    const r = resultFor(p.form, set);
    if (!r || r.verdict !== 'expected') continue;
    const status = r.evidence.status;
    if (status === undefined || status < 400 || status >= 500) continue;
    const o = outcomeOf(p.form, r);
    if (o?.kind !== 'text') continue;
    const key = `${o.role}|${o.text}`;
    const c = counts.get(key);
    if (c) c.n += 1;
    else counts.set(key, { o, n: 1 });
  }
  return [...counts.values()].sort((a, b) => b.n - a.n)[0]?.o;
}

interface Builder {
  flow: Flow;
  cases: GenCase[];
  notes: string[];
  password?: string;
}

function realisticPassword(realistic: InputSet): string | undefined {
  const key = Object.keys(realistic.values).find(
    (k) => /password/i.test(k) && !/confirm|repeat/i.test(k),
  );
  return key === undefined ? undefined : realistic.values[key];
}

function addCase(
  b: Builder,
  p: Probed,
  set: InputSet,
  outcome: Outcome,
  opts: { prefix?: string[]; label: string; derived?: boolean; happy?: boolean },
): void {
  const ctx: ValueCtx = {
    signup: b.flow.kind === 'signup',
    ...(b.password !== undefined && { password: b.password }),
    n: b.cases.length + 1,
  };
  const steps = formSteps(p.form, p.template, p.realistic, set, ctx);
  if (!Array.isArray(steps)) {
    b.notes.push(`"${set.name}" on ${routeOf(p.form.url)}: ${steps.skip}`);
    return;
  }
  let name = `${b.flow.kind}: ${opts.label} → ${describeOutcome(outcome)}`;
  for (let k = 2; b.cases.some((c) => c.name === name); k++) name = `${name} (${k})`;
  b.cases.push({
    name,
    derived: opts.derived === true,
    ...(opts.happy && { happy: true }),
    form: routeOf(p.form.url),
    set: set.name,
    values: { ...p.realistic.values, ...set.values },
    body: [...(opts.prefix ?? []), ...steps, assertion(outcome)],
  });
}

const CONFIRM = /confirm|repeat|again|re-?enter|re-?type|verify/i;

/** Confirmation fields of `key`: labelled like one, holding the same realistic value. */
export function mirrorsOf(key: string, realistic: InputSet): string[] {
  const v = realistic.values[key];
  if (v === undefined || v === '' || CONFIRM.test(key)) return [];
  return Object.keys(realistic.values).filter(
    (k) => k !== key && CONFIRM.test(k) && realistic.values[k] === v,
  );
}

/** Edge-set and derived cases for one form of the flow. */
function formCases(b: Builder, p: Probed, prefix: string[], labelPrefix: string): void {
  for (const set of p.edges) {
    const r = resultFor(p.form, set);
    const where = `"${set.name}" on ${routeOf(p.form.url)}`;
    if (!r) {
      b.notes.push(`${where}: no result`);
      continue;
    }
    if (r.verdict !== 'expected') {
      b.notes.push(`${where}: judged ${r.verdict}${r.category ? ` (${r.category})` : ''}`);
      continue;
    }
    const o = outcomeOf(p.form, r);
    if (!o) {
      b.notes.push(`${where}: no URL change and no status/alert text to assert`);
      continue;
    }
    addCase(b, p, set, o, { prefix, label: `${labelPrefix}${set.name}` });
  }

  const required = p.form.fields.filter((f) => f.required);
  if (required.length < 2) return;
  const rejected = rejectionOf(p);
  if (!rejected) {
    b.notes.push(`${routeOf(p.form.url)}: no rejection message observed, so no derived tests`);
    return;
  }
  for (const field of required) {
    const key = keyFor(field.label, '', p.realistic);
    if (key === undefined) {
      b.notes.push(`${routeOf(p.form.url)}: field "${field.label}" is not in the plan's sets`);
      continue;
    }
    // A confirmation field mirrors its source: emptying the password alone would only test
    // "passwords do not match", so its confirmation is emptied with it.
    const mirrors = mirrorsOf(key, p.realistic);
    const emptied = [key, ...mirrors];
    const values = { ...p.realistic.values };
    for (const k of emptied) values[k] = '';
    const label = emptied.join(' + ');
    const covered = [p.realistic, ...p.edges].find((s) =>
      sameValues({ ...p.realistic.values, ...s.values }, values),
    );
    if (covered) {
      b.notes.push(`only ${label} empty: already covered by "${covered.name}"`);
      continue;
    }
    const set: InputSet = { name: `only ${label} empty (derived)`, kind: 'edge', values };
    addCase(b, p, set, rejected, { prefix, label: `${labelPrefix}${set.name}`, derived: true });
  }
}

/** The happy path of a form: steps + assertion, or why it can't be a test. */
function realisticOutcome(p: Probed): Outcome | { skip: string } {
  const r = resultFor(p.form, p.realistic);
  const where = routeOf(p.form.url);
  if (!r) return { skip: `${where}: the realistic set has no result` };
  if (r.verdict !== 'expected') {
    return { skip: `${where}: the realistic set was judged ${r.verdict}` };
  }
  return outcomeOf(p.form, r) ?? { skip: `${where}: no URL change and no status/alert text` };
}

/**
 * GEN-2: the test cases of a flow. One happy path (the realistic set, when it was judged
 * expected and has an assertable outcome), one test per edge set
 * judged expected with an assertable outcome, and "only <field> empty" tests derived from the
 * realistic set for forms with ≥ 2 required fields (asserting the form's observed rejection
 * text). A chained checkout flow starts its checkout tests by adding to the cart. Sets that get
 * no test are listed in `notes`; a flow that can't have a happy path is skipped with the reason.
 */
export function buildCases(flow: Flow, forms: readonly FormRecord[]): CasesResult {
  const chain = flow.formIds.map((id) => forms.find((f) => f.id === id));
  if (chain.some((f) => f === undefined)) return { skip: 'a form of this flow is missing' };
  const records = chain as FormRecord[];
  const target = records.at(-1) as FormRecord;
  const main = probed(target);
  if ('skip' in main) return main;

  const b: Builder = { flow, cases: [], notes: [] };
  if (flow.kind === 'signup') {
    const pw = realisticPassword(main.realistic);
    if (pw !== undefined) b.password = pw;
  }

  // Chained: the earlier forms (add to cart) run first with their realistic set. A form whose
  // realistic set can't be a step (not judged expected, nothing to assert) loses only that step;
  // its own expected edge and derived tests are still generated, standalone.
  let prefix: string[] = [];
  const earlier: Probed[] = [];
  for (const form of records.slice(0, -1)) {
    const p = probed(form);
    if ('skip' in p) {
      b.notes.push(`chain step skipped: ${p.skip}`);
      continue;
    }
    earlier.push(p);
    const o = realisticOutcome(p);
    if ('skip' in o) {
      b.notes.push(`chain step skipped: ${o.skip}`);
      continue;
    }
    const steps = formSteps(p.form, p.template, p.realistic, p.realistic, {
      signup: false,
      n: 0,
    });
    if (!Array.isArray(steps)) {
      b.notes.push(`chain step skipped: ${steps.skip}`);
      continue;
    }
    prefix = [...prefix, ...steps, assertion(o)];
  }

  const happy = realisticOutcome(main);
  if ('skip' in happy) b.notes.push(`happy path skipped: ${happy.skip}`);
  else addCase(b, main, main.realistic, happy, { prefix, label: 'realistic', happy: true });
  for (const p of earlier) formCases(b, p, [], 'add to cart: ');
  formCases(b, main, prefix, '');
  if (b.cases.length === 0) {
    return { skip: `no input set could become a test: ${b.notes.join('; ') || 'none'}` };
  }
  return { cases: b.cases, notes: b.notes };
}

/** The spec file for a flow's cases (header comment, imports, helpers, one test per case). */
export function renderSpec(
  flow: Flow,
  forms: readonly FormRecord[],
  cases: readonly GenCase[],
  opts: { date: string },
): string {
  const sources = flow.formIds
    .map((id) => forms.find((f) => f.id === id))
    .filter((f): f is FormRecord => f !== undefined)
    .map((f) => routeOf(f.url));
  const body = cases.flatMap((c) => c.body).join('\n');
  const lines = [
    `// Generated by explorer on ${opts.date} for the ${flow.kind} flow.`,
    `// Source form${sources.length > 1 ? 's' : ''}: ${sources.join(' → ')}`,
    '// Review before promoting to tests/regression/.',
    "import { test, expect } from '@playwright/test';",
    '',
  ];
  if (body.includes('uniqueEmail(')) {
    lines.push(
      '/** A fresh address per test and run, so signups never collide. */',
      'const uniqueEmail = (n: number): string => `user+${Date.now()}-${n}@example.test`;',
    );
  }
  if (/\bPASSWORD\b/.test(body)) lines.push(`const PASSWORD = ${lit(TEST_PASSWORD)};`);
  if (lines.at(-1) !== '') lines.push('');
  for (const c of cases) {
    lines.push(`test(${lit(c.name)}, async ({ page }) => {`);
    for (const l of c.body) lines.push(`  ${l}`);
    lines.push('});', '');
  }
  return lines.join('\n');
}

/** GEN-2: a flow's spec, or why there is none. */
export function toSpec(
  flow: Flow,
  forms: readonly FormRecord[],
  opts: { date: string },
): { code: string; cases: GenCase[]; notes: string[] } | { skip: string } {
  const built = buildCases(flow, forms);
  if ('skip' in built) return built;
  return { ...built, code: renderSpec(flow, forms, built.cases, opts) };
}
