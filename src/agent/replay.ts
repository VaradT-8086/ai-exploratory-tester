import { McpError } from '../core/errors.js';
import type { FormRecord, InputSet, McpCall } from '../core/types.js';
import type { AgentMcp } from './mcp.js';
import { snapshotYaml } from './snapshot.js';

const ACTIONS =
  'fill|click|dblclick|check|uncheck|setChecked|selectOption|press|pressSequentially|type';
const LINE = new RegExp(
  `^await page\\.((?:getBy|locator|frameLocator)[\\s\\S]+?)\\.(?:${ACTIONS})\\(`,
);

/** The locator a code line acted on: `getByRole('button', { name: 'Go' })`, `locator('#a')`. */
export function locatorOf(line: string): string | undefined {
  return LINE.exec(line)?.[1];
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * The set key a recorded field corresponds to. By name: exact, then case-insensitive; then by
 * the recorded value when exactly one realistic key holds it; then by whole words (punctuation
 * ignored, one's words all in the other). Undefined when nothing fits.
 */
export function keyFor(
  name: string | undefined,
  recorded: string,
  realistic: InputSet,
): string | undefined {
  const keys = Object.keys(realistic.values);
  if (name !== undefined) {
    const exact = keys.find((k) => k === name);
    if (exact) return exact;
    const ci = keys.find((k) => k.toLowerCase() === name.toLowerCase());
    if (ci) return ci;
  }
  const byValue = keys.filter((k) => realistic.values[k] === recorded);
  if (byValue.length === 1) return byValue[0];
  const words = (x: string) => new Set(norm(x).split(' ').filter(Boolean));
  const nw = name === undefined ? new Set<string>() : words(name);
  if (nw.size > 0) {
    const within = (a: Set<string>, b: Set<string>) => [...a].every((w) => b.has(w));
    const loose = (byValue.length > 1 ? byValue : keys).filter((k) => {
      const kw = words(k);
      return kw.size > 0 && (within(kw, nw) || within(nw, kw));
    });
    // The longest key is the most specific ("Confirm password" over "Password").
    return loose.sort((a, b) => b.length - a.length)[0];
  }
  return undefined;
}

/** The value replay enters: the edge set's value for that key, else the recorded (realistic) one. */
export function substitute(
  name: string | undefined,
  recorded: string,
  realistic: InputSet,
  set: InputSet,
): string {
  const key = keyFor(name, recorded, realistic);
  return key !== undefined && key in set.values ? (set.values[key] ?? recorded) : recorded;
}

/**
 * The ref of the element a description names in a fresh snapshot: an element whose quoted name
 * equals the description, else the longest quoted name the description contains
 * ("Send message button" → `button "Send message"`).
 */
export function resolveRef(yaml: string, description: string | undefined): string | undefined {
  if (!description) return undefined;
  const items = [...yaml.matchAll(/- ([\w-]+) "((?:[^"\\]|\\.)*)"[^\n]*\[ref=(\w+)\]/g)].map(
    (m) => ({ role: m[1] ?? '', name: m[2] ?? '', ref: m[3] ?? '' }),
  );
  const d = description.toLowerCase();
  // Same name twice (a nav link and a button "Sign up"): the role the description mentions wins.
  const byRole = (a: { role: string }, b: { role: string }) =>
    Number(d.includes(b.role)) - Number(d.includes(a.role));
  const exact = items.filter((i) => i.name.toLowerCase() === d).sort(byRole)[0];
  if (exact) return exact.ref;
  return items
    .filter((i) => i.name && d.includes(i.name.toLowerCase()))
    .sort((a, b) => b.name.length - a.name.length || byRole(a, b))[0]?.ref;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/**
 * The template call with targets and values for this set: targets from the recorded locators
 * (refs change on every navigation), else re-resolved by description in the fresh snapshot, else
 * as recorded; values substituted by field.
 */
export function replayArgs(
  step: McpCall,
  yaml: string,
  realistic: InputSet,
  set: InputSet,
): Record<string, unknown> {
  const args = structuredClone(step.args);
  const lines = step.code ?? [];
  const target = (i: number, description: string | undefined, recorded: unknown) =>
    (lines[i] !== undefined ? locatorOf(lines[i]) : undefined) ??
    resolveRef(yaml, description) ??
    recorded;

  switch (step.tool) {
    case 'browser_fill_form': {
      const fields = Array.isArray(args.fields) ? (args.fields as Record<string, unknown>[]) : [];
      // One code line per field, in order; if the counts differ, don't trust the pairing.
      const paired = lines.length === fields.length;
      args.fields = fields.map((f, i) => {
        const name = str(f.name);
        const value = str(f.value) ?? '';
        return {
          ...f,
          target: paired ? target(i, name, f.target) : (resolveRef(yaml, name) ?? f.target),
          value: substitute(name, value, realistic, set),
        };
      });
      return args;
    }
    case 'browser_type':
      args.target = target(0, str(args.element), args.target);
      args.text = substitute(str(args.element), str(args.text) ?? '', realistic, set);
      return args;
    case 'browser_select_option': {
      args.target = target(0, str(args.element), args.target);
      const values = Array.isArray(args.values) ? (args.values as unknown[]).map(String) : [];
      if (values.length === 1) {
        args.values = [substitute(str(args.element), values[0] ?? '', realistic, set)];
      }
      return args;
    }
    case 'browser_click':
      args.target = target(0, str(args.element), args.target);
      return args;
    default:
      return args;
  }
}

export interface ReplayOutcome<M> {
  /** The replay's own calls (not the form's action log). */
  log: McpCall[];
  /** The mark taken just before the submit. */
  submitMark?: M;
  /** The submit ran and succeeded. False when replay stopped at a failed call. */
  submitted: boolean;
  /**
   * Why replay stopped before submitting: a call failed (for example letters typed into a number
   * field). The set was never really tried, so this is an `error` result, not a finding.
   */
  error?: string;
}

/**
 * Replay step (3.7): reset to the form's URL, take a fresh snapshot, then repeat the template
 * with this set's values (a field the set doesn't cover keeps its realistic value) and the
 * recorded submit. No LLM calls. If any call fails, replay stops there without submitting:
 * submitting anyway would send the realistic values under the edge set's name.
 */
export async function replayForm<M>(
  form: Pick<FormRecord, 'url'>,
  template: readonly McpCall[],
  realistic: InputSet,
  set: InputSet,
  mcp: AgentMcp,
  mark?: () => Promise<M>,
): Promise<ReplayOutcome<M>> {
  const saved = mcp.actionLog;
  const log: McpCall[] = [];
  mcp.actionLog = log;
  let submitMark: M | undefined;
  let error: string | undefined;
  try {
    const nav = await mcp.call('browser_navigate', { url: form.url });
    if (!nav.ok) throw new McpError(`could not reopen ${form.url}: ${nav.text.slice(0, 200)}`);
    const yaml = snapshotYaml((await mcp.call('browser_snapshot', {})).text);
    for (const [i, step] of template.entries()) {
      const args = replayArgs(step, yaml, realistic, set);
      const isSubmit = i === template.length - 1;
      if (isSubmit && mark) {
        mcp.actionLog = undefined;
        try {
          submitMark = await mark();
        } finally {
          mcp.actionLog = log;
        }
      }
      const r = await mcp.call(step.tool, args);
      if (!r.ok) {
        error = `${isSubmit ? 'submit' : step.tool} failed: ${log.at(-1)?.summary ?? 'error'}`;
        break;
      }
    }
  } finally {
    mcp.actionLog = saved;
  }
  return {
    log,
    submitted: error === undefined && template.length > 0,
    ...(error !== undefined && { error }),
    ...(submitMark !== undefined && { submitMark }),
  };
}
