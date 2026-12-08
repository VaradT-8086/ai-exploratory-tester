import { LlmError, McpError } from '../core/errors.js';
import type { FormPlan, FormRecord, InputSet } from '../core/types.js';
import type { ChatRequest, LlmProvider, Msg } from '../llm/provider.js';
import type { AgentMcp } from './mcp.js';
import { loadPrompt, PROMPTS } from './prompts.js';
import { parseReply, PlanSchema, providerSchema, type PlanReply } from './schemas.js';
import { snapshotYaml, trimSnapshot } from './snapshot.js';

/** Characters of the form's snapshot region sent to the model (AI-2 trimming). */
export const PLAN_SNAPSHOT_CHARS = 6000;

export interface PlanOptions {
  /** `llm.maxFormSets`: 1 realistic + at most maxFormSets − 1 edge sets. */
  maxFormSets: number;
  temperature: number;
}

export interface PlanOutcome {
  plan: FormPlan;
  /** The trimmed snapshot the plan was made from (act starts from the same page state). */
  snapshot: string;
  /** The whole snapshot YAML (act looks element names up in it for the denylist). */
  yaml: string;
}

const EMAIL = /^([^\s@+]+)(\+[^\s@]*)?@([^\s@]+\.[^\s@]+)$/;

/** The labels used to find the form in a snapshot. */
export const anchorsOf = (form: Pick<FormRecord, 'fields'>): string[] =>
  form.fields.map((f) => f.label);

/** The detected fields as prompt lines: `- "Email" (textbox, required, type=email)`. */
export function describeFields(form: Pick<FormRecord, 'fields'>): string {
  return form.fields
    .map((f) => {
      const bits = [f.role, f.required ? 'required' : '', f.type ? `type=${f.type}` : ''];
      return `- ${JSON.stringify(f.label)} (${bits.filter(Boolean).join(', ')})`;
    })
    .join('\n');
}

/** Why a schema-valid plan is still unusable, or undefined. */
function problemWith(reply: PlanReply): string | undefined {
  if (!reply.sets.some((s) => s.kind === 'realistic'))
    return 'there is no set with kind "realistic"';
  return undefined;
}

/**
 * Turn a valid reply into the plan the agent runs (deterministic):
 * - the first realistic set comes first, other realistic sets are dropped;
 * - at most `maxFormSets − 1` edge sets, in the model's order;
 * - edge keys are mapped to the realistic set's keys when they differ only in case or spacing;
 * - set names are made unique;
 * - a valid email shared by several sets (or left out of an edge set, which would replay the
 *   realistic one) gets a `+<n>` tag per edge set, so a signup's realistic set doesn't make every
 *   later replay fail with "already registered".
 */
export function finalisePlan(reply: PlanReply, maxFormSets: number): FormPlan {
  const realistic = reply.sets.find((s) => s.kind === 'realistic');
  if (!realistic) throw new Error('finalisePlan: no realistic set');
  const edges = reply.sets.filter((s) => s.kind === 'edge').slice(0, Math.max(0, maxFormSets - 1));
  const norm = (k: string) => k.toLowerCase().replace(/\s+/g, ' ').trim();
  const keyFor = new Map(Object.keys(realistic.values).map((k) => [norm(k), k]));

  const used = new Set<string>();
  const uniqueName = (name: string): string => {
    const base = name.trim() || 'set';
    let n = base;
    for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base} ${i}`;
    used.add(n.toLowerCase());
    return n;
  };

  const sets: InputSet[] = [
    { name: uniqueName(realistic.name), kind: 'realistic', values: { ...realistic.values } },
    ...edges.map((e) => ({
      name: uniqueName(e.name),
      kind: 'edge' as const,
      values: Object.fromEntries(
        Object.entries(e.values).map(([k, v]) => [keyFor.get(norm(k)) ?? k, v]),
      ),
    })),
  ];

  for (const [key, value] of Object.entries(realistic.values)) {
    const m = EMAIL.exec(value.trim());
    if (!m) continue;
    sets.forEach((s, i) => {
      if (i === 0) return;
      const v = s.values[key];
      if (v === undefined || v.trim().toLowerCase() === value.trim().toLowerCase()) {
        s.values[key] = `${m[1]}+${i}@${m[3]}`;
      }
    });
  }

  return {
    purpose: reply.purpose.trim(),
    ...(reply.flow && { flow: reply.flow }),
    sets,
  };
}

/**
 * Plan step (3.5): navigate to the form's page, snapshot it, trim the snapshot to the form's
 * region and ask the model (plan.v1) for a purpose, a flow kind and the input sets. An invalid
 * reply is retried once with the reason appended (a different request, so not a cache hit);
 * a second invalid reply throws `LlmError`.
 */
export async function planForm(
  form: FormRecord,
  mcp: AgentMcp,
  llm: LlmProvider,
  opts: PlanOptions,
): Promise<PlanOutcome> {
  const nav = await mcp.call('browser_navigate', { url: form.url });
  if (!nav.ok) throw new McpError(`could not open ${form.url}: ${nav.text.slice(0, 200)}`);
  const snap = await mcp.call('browser_snapshot', {});
  const yaml = snapshotYaml(snap.text);
  if (!snap.ok || !yaml) throw new McpError(`no snapshot of ${form.url}`);
  const snapshot = trimSnapshot(yaml, anchorsOf(form), {
    before: 80,
    after: 80,
    maxChars: PLAN_SNAPSHOT_CHARS,
  });

  const edgeMax = Math.max(0, opts.maxFormSets - 1);
  const messages: Msg[] = [
    {
      role: 'user',
      content: [
        `Page URL: ${form.url}`,
        '',
        'Detected fields:',
        describeFields(form),
        '',
        `Edge-case sets wanted: up to ${edgeMax}`,
        '',
        'Accessibility snapshot of the form region:',
        '```yaml',
        snapshot,
        '```',
      ].join('\n'),
    },
  ];
  const req = (): ChatRequest => ({
    purpose: 'plan',
    promptVersion: PROMPTS.plan,
    system: loadPrompt(PROMPTS.plan),
    messages,
    jsonSchema: providerSchema(PlanSchema),
    temperature: opts.temperature,
  });

  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await llm.chat(req());
    const parsed = parseReply(PlanSchema, reply.text);
    const error = parsed.ok ? problemWith(parsed.value) : parsed.error;
    if (parsed.ok && !error) {
      return { plan: finalisePlan(parsed.value, opts.maxFormSets), snapshot, yaml };
    }
    lastError = error ?? 'invalid reply';
    messages.push(
      { role: 'assistant', content: reply.text ?? '' },
      {
        role: 'user',
        content: `That reply is invalid: ${lastError}. Return JSON only, matching the schema.`,
      },
    );
  }
  throw new LlmError(`plan for ${form.url} is invalid after one retry: ${lastError}`);
}
