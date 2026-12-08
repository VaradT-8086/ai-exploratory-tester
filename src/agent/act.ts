import type { FormRecord, InputSet, McpCall } from '../core/types.js';
import { inScope, type ScopeRules } from '../core/url.js';
import type { LlmProvider, Msg, ToolCall } from '../llm/provider.js';
import type { AgentMcp } from './mcp.js';
import { anchorsOf } from './plan.js';
import { loadPrompt, PROMPTS } from './prompts.js';
import { pageUrlOf, refLabel, snapshotYaml, trimToolResult } from './snapshot.js';

/** Section 3.6: the act loop runs a little warmer than plan and judge. */
export const ACT_TEMPERATURE = 0.2;
/** Characters of one tool result sent back to the model. */
export const TOOL_RESULT_CHARS = 6000;

/** Calls that set a field's value; replay substitutes their values. */
export const VALUE_TOOLS = ['browser_fill_form', 'browser_type', 'browser_select_option'] as const;
/** Calls replay repeats as recorded (in order, from a fresh page). */
export const INTERACTION_TOOLS = [...VALUE_TOOLS, 'browser_click', 'browser_press_key'] as const;

export interface ActOptions<M> {
  maxAgentSteps: number;
  scope: ScopeRules;
  denyRe: readonly RegExp[];
  /** The trimmed snapshot from the plan step (the page the session starts on). */
  snapshot: string;
  /** The whole snapshot YAML from the plan step (for element-name lookups). */
  yaml: string;
  /**
   * Called just before every call that may submit the form (click, key press, type with submit),
   * outside the action log. Evidence uses it to note what happened before the submit.
   */
  mark?: () => Promise<M>;
}

export type ActStop = 'done' | 'no-done' | 'max-steps';

export interface ActOutcome<M> {
  /** The calls of this session (refusals included), as appended to the action log. */
  log: McpCall[];
  /** The model's `DONE:` line, or why the loop stopped. */
  done: string;
  stop: ActStop;
  /** LLM calls made. */
  steps: number;
  /** The value-setting calls and the submit, in order: what replay repeats. Empty if never submitted. */
  template: McpCall[];
  /** The mark taken just before the template's submit call. */
  submitMark?: M;
}

const isSubmitLike = (c: Pick<McpCall, 'tool' | 'args'>): boolean =>
  c.tool === 'browser_click' ||
  c.tool === 'browser_press_key' ||
  (c.tool === 'browser_type' && c.args.submit === true);

/**
 * Index of the call that submitted the form: the last successful click on a button (by the
 * locator it ran or its description), key press or type-with-submit; failing that, the last
 * successful click. -1 when nothing was submitted.
 */
export function submitIndex(log: readonly McpCall[]): number {
  const ok = log.map((c, i) => ({ c, i })).filter(({ c }) => c.ok);
  const BUTTON = /\bbutton\b|submit/i;
  const button = (c: McpCall) =>
    (c.code ?? []).some((l) => BUTTON.test(l)) ||
    BUTTON.test(typeof c.args.element === 'string' ? c.args.element : '');
  const pick = (pred: (c: McpCall) => boolean) => ok.filter(({ c }) => pred(c)).at(-1)?.i ?? -1;
  const i = pick(
    (c) =>
      (c.tool === 'browser_click' && button(c)) ||
      c.tool === 'browser_press_key' ||
      (c.tool === 'browser_type' && c.args.submit === true),
  );
  return i >= 0 ? i : pick((c) => c.tool === 'browser_click');
}

/** The replay template: successful interactions up to and including the submit (3.6). */
export function deriveTemplate(log: readonly McpCall[]): { template: McpCall[]; submit: number } {
  const submit = submitIndex(log);
  if (submit < 0) return { template: [], submit };
  const tools: readonly string[] = INTERACTION_TOOLS;
  const template = log.filter((c, i) => i <= submit && c.ok && tools.includes(c.tool));
  return { template: structuredClone(template), submit };
}

/** The first user message: where the session is, the values, and the page. */
export function actRequestText(form: FormRecord, set: InputSet, snapshot: string): string {
  return [
    `Page URL: ${form.url}`,
    '',
    'Values to enter (field label → value):',
    JSON.stringify(set.values, null, 2),
    '',
    'Accessibility snapshot of the page:',
    '```yaml',
    snapshot,
    '```',
  ].join('\n');
}

const NUDGE =
  'If the form has been submitted and the page has responded, reply with ' +
  '`DONE: <one-line description of what happened>` and no tool calls. Otherwise continue with tool calls.';

/**
 * Act step (3.6): the model fills and submits the form with the realistic set through the
 * model-facing MCP tools (act.v1, temperature 0.2). It ends on `DONE: …` without tool calls, after
 * `maxAgentSteps` LLM calls, or when the budget throws `BudgetExceeded` (propagated; the calls so
 * far stay in the action log). Guardrails answer the model with an error instead of acting:
 * tools outside the model set, navigation out of scope, clicks on denylisted elements.
 */
export async function actForm<M>(
  form: FormRecord,
  set: InputSet,
  mcp: AgentMcp,
  llm: LlmProvider,
  opts: ActOptions<M>,
): Promise<ActOutcome<M>> {
  const log = mcp.actionLog ?? (mcp.actionLog = []);
  const start = log.length;
  const tools = await mcp.modelTools();
  const allowed = new Set(tools.map((t) => t.name));
  const anchors = anchorsOf(form);
  let yaml = opts.yaml;
  let url = form.url;
  const marks = new Map<number, M>();

  const refuse = (tc: ToolCall, why: string): string => {
    log.push({ tool: tc.name, args: tc.args, ok: false, summary: `refused: ${why}`, ms: 0 });
    return `Error: ${why}`;
  };

  const exec = async (tc: ToolCall): Promise<string> => {
    if (!allowed.has(tc.name)) return refuse(tc, `tool ${tc.name} is not available`);
    if (tc.name === 'browser_navigate') {
      let target: string;
      try {
        target = new URL(typeof tc.args.url === 'string' ? tc.args.url : '', url).href;
      } catch {
        return refuse(tc, 'invalid URL');
      }
      if (!inScope(target, opts.scope)) {
        return refuse(tc, `navigation to ${target} is outside the allowed scope`);
      }
    }
    if (tc.name === 'browser_click') {
      const element = typeof tc.args.element === 'string' ? tc.args.element : '';
      const target = typeof tc.args.target === 'string' ? tc.args.target : '';
      const label = refLabel(yaml, target) ?? target;
      const hit = opts.denyRe.find((re) => re.test(element) || re.test(label));
      if (hit) return refuse(tc, `clicking "${element || label}" is not allowed (denylist ${hit})`);
    }
    if (opts.mark && isSubmitLike({ tool: tc.name, args: tc.args })) {
      // Outside the action log: these orchestrator calls are not part of the user's journey.
      const saved = mcp.actionLog;
      mcp.actionLog = undefined;
      try {
        marks.set(log.length, await opts.mark());
      } finally {
        mcp.actionLog = saved;
      }
    }
    const r = await mcp.call(tc.name, tc.args);
    url = pageUrlOf(r.text) ?? url;
    const y = snapshotYaml(r.text);
    if (y) yaml = y;
    return trimToolResult(r.text, anchors, TOOL_RESULT_CHARS);
  };

  const messages: Msg[] = [{ role: 'user', content: actRequestText(form, set, opts.snapshot) }];
  let steps = 0;
  let nudged = false;
  let done = '';
  let stop: ActStop = 'max-steps';
  while (steps < opts.maxAgentSteps) {
    const reply = await llm.chat({
      purpose: 'act',
      promptVersion: PROMPTS.act,
      system: loadPrompt(PROMPTS.act),
      messages,
      tools,
      temperature: ACT_TEMPERATURE,
    });
    steps += 1;
    const calls = reply.toolCalls ?? [];
    messages.push({
      role: 'assistant',
      content: reply.text ?? '',
      ...(calls.length > 0 && { toolCalls: calls }),
    });
    if (calls.length > 0) {
      for (const tc of calls) {
        messages.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content: await exec(tc) });
      }
      continue;
    }
    const text = (reply.text ?? '').trim();
    const m = /DONE:\s*([^\n]*)/.exec(text);
    if (m) {
      done = m[1]?.trim() || 'done';
      stop = 'done';
      break;
    }
    if (!nudged) {
      nudged = true;
      messages.push({ role: 'user', content: NUDGE });
      continue;
    }
    done = text.split('\n')[0] || 'no reply';
    stop = 'no-done';
    break;
  }
  if (stop === 'max-steps') done = `stopped after ${opts.maxAgentSteps} steps`;

  const session = log.slice(start);
  const { template, submit } = deriveTemplate(session);
  const submitMark = submit >= 0 ? marks.get(start + submit) : undefined;
  return {
    log: session,
    done,
    stop,
    steps,
    template,
    ...(submitMark !== undefined && { submitMark }),
  };
}
