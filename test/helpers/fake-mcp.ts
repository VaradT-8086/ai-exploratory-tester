import { readFileSync } from 'node:fs';
import path from 'node:path';
import { codeLines, type AgentMcp, type ToolResult } from '../../src/agent/mcp.js';
import type { McpCall } from '../../src/core/types.js';
import type { ToolDef } from '../../src/llm/provider.js';

/** A recorded MCP tool result from `test/fixtures/mcp/`. */
export const mcpFixture = (name: string): string =>
  readFileSync(path.resolve(import.meta.dirname, '../fixtures/mcp', name), 'utf8');

type Handler = (args: Record<string, unknown>, n: number) => string | ToolResult;

/**
 * A scripted MCP session for unit tests: each tool name maps to a handler returning the result
 * text (ok) or a full ToolResult. Unscripted tools fail the test loudly. Calls are recorded.
 */
export class FakeMcp implements AgentMcp {
  readonly calls: { name: string; args: Record<string, unknown> }[] = [];
  actionLog?: McpCall[];
  private readonly counts = new Map<string, number>();

  constructor(
    private readonly handlers: Record<string, Handler>,
    private readonly tools: ToolDef[] = [],
  ) {}

  // eslint-disable-next-line @typescript-eslint/require-await -- mirrors the async session
  async modelTools(): Promise<ToolDef[]> {
    return this.tools;
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- mirrors the async session
  async call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    this.calls.push({ name, args });
    const n = this.counts.get(name) ?? 0;
    this.counts.set(name, n + 1);
    const h = this.handlers[name];
    if (!h) throw new Error(`FakeMcp: no handler for ${name}`);
    const r = h(args, n);
    const result = typeof r === 'string' ? { ok: true, text: r, images: [] } : r;
    const code = result.ok ? codeLines(result.text) : [];
    this.actionLog?.push({
      tool: name,
      args,
      ok: result.ok,
      summary: 'fake',
      ms: 0,
      ...(code.length > 0 && { code }),
    });
    return result;
  }
}
