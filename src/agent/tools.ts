import { McpError } from '../core/errors.js';
import type { ToolDef } from '../llm/provider.js';

/** The pinned server (package.json); named in errors so a mismatch is easy to trace. */
export const MCP_VERSION = '@playwright/mcp 0.0.86';

/** Tools the model may call (AI-2). */
export const MODEL_TOOLS = [
  'browser_navigate',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_fill_form',
  'browser_select_option',
  'browser_press_key',
  'browser_wait_for',
] as const;

/** Tools only the orchestrator calls (evidence, screenshots); never offered to the model. */
export const ORCHESTRATOR_TOOLS = [
  'browser_navigate_back',
  'browser_network_requests',
  'browser_console_messages',
  'browser_take_screenshot',
] as const;

export type ModelTool = (typeof MODEL_TOOLS)[number];
export type AllowedTool = ModelTool | (typeof ORCHESTRATOR_TOOLS)[number];

const ALLOWED: ReadonlySet<string> = new Set([...MODEL_TOOLS, ...ORCHESTRATOR_TOOLS]);
const MODEL: ReadonlySet<string> = new Set(MODEL_TOOLS);

/** Probing can't work without these. */
export const REQUIRED_TOOLS: readonly AllowedTool[] = [
  'browser_navigate',
  'browser_snapshot',
  'browser_click',
  'browser_fill_form',
  'browser_type',
  'browser_network_requests',
  'browser_console_messages',
];

/**
 * Argument properties that replay and evidence rely on, as `tool: path` where `[]` steps into
 * array items. Checked against the live schemas at start.
 */
export const REQUIRED_PROPS: Readonly<Record<string, readonly string[]>> = {
  browser_navigate: ['url'],
  browser_click: ['target'],
  browser_type: ['target', 'text'],
  browser_fill_form: ['fields[].target', 'fields[].value'],
  browser_select_option: ['target', 'values'],
  browser_network_requests: ['static'],
  browser_console_messages: ['level'],
};

/** Properties dropped from every schema and call: they write files on the host. */
export const STRIPPED_PROPS = ['filename'] as const;

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export const isAllowed = (name: string): name is AllowedTool => ALLOWED.has(name);
export const isModelTool = (name: string): name is ModelTool => MODEL.has(name);

type Schema = { properties?: Record<string, Schema>; items?: Schema; [k: string]: unknown };

function hasPath(schema: Schema, path: string): boolean {
  let s: Schema | undefined = schema;
  for (const part of path.split('.')) {
    const arr = part.endsWith('[]');
    s = s?.properties?.[arr ? part.slice(0, -2) : part];
    if (arr) s = s?.items;
    if (!s) return false;
  }
  return true;
}

/**
 * Check the live tool list: every required tool and property must exist, or probing can't run
 * (`McpError` naming what's missing). Returns warnings for missing optional tools.
 */
export function checkTools(tools: readonly McpTool[]): string[] {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const missing: string[] = REQUIRED_TOOLS.filter((n) => !byName.has(n));
  for (const [name, paths] of Object.entries(REQUIRED_PROPS)) {
    const t = byName.get(name);
    if (!t) continue;
    for (const p of paths) if (!hasPath(t.inputSchema, p)) missing.push(`${name}.${p}`);
  }
  if (missing.length) {
    throw new McpError(
      `the MCP server lacks what form probing needs: ${missing.join(', ')} (expected ${MCP_VERSION})`,
    );
  }
  return [...ALLOWED]
    .filter((n) => !byName.has(n))
    .map((n) => `MCP tool ${n} is not available; continuing without it`);
}

/** A schema without `$schema` and without the file-writing properties. */
export function cleanSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const strip = new Set<string>(STRIPPED_PROPS);
  const out: Record<string, unknown> = { ...schema };
  delete out.$schema;
  const props = schema.properties as Record<string, unknown> | undefined;
  if (props) {
    out.properties = Object.fromEntries(Object.entries(props).filter(([k]) => !strip.has(k)));
  }
  if (Array.isArray(schema.required)) {
    out.required = (schema.required as string[]).filter((k) => !strip.has(k));
  }
  return out;
}

/** The model-facing subset as provider tool definitions (live schemas, cleaned). */
export function toToolDefs(tools: readonly McpTool[]): ToolDef[] {
  const order = (n: string) => MODEL_TOOLS.indexOf(n as ModelTool);
  return tools
    .filter((t) => isModelTool(t.name))
    .sort((a, b) => order(a.name) - order(b.name))
    .map((t) => ({
      name: t.name,
      description: t.description ?? t.name,
      parameters: cleanSchema(t.inputSchema),
    }));
}
