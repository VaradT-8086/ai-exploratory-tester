import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { McpError } from '../core/errors.js';
import type { McpCall } from '../core/types.js';
import {
  checkTools,
  isAllowed,
  MCP_VERSION,
  STRIPPED_PROPS,
  toToolDefs,
  type AllowedTool,
  type McpTool,
} from './tools.js';
import type { ToolDef } from '../llm/provider.js';

const CALL_TIMEOUT_MS = 60_000;
const SUMMARY_MAX = 200;

export interface McpOptions {
  /** `auth.storageState`, absolute. */
  storageState?: string;
  /** Warnings and debug lines. */
  log?: { warn(msg: string): void; debug(msg: string): void };
  /** Extra server flags (tests). */
  extraArgs?: string[];
  /** Chromium args for the MCP browser (the local-only host rule), passed through `--config`. */
  browserArgs?: string[];
}

/** One tool result: text parts joined, images kept as base64. */
export interface ToolResult {
  ok: boolean;
  text: string;
  images: { data: string; mimeType: string }[];
}

/** What the agent steps need from a session (unit tests pass a fake). */
export type AgentMcp = Pick<McpSession, 'call' | 'modelTools' | 'actionLog'>;

/** The lines of a result's `### Ran Playwright code` block (`await page.…;`), comments dropped. */
export function codeLines(text: string): string[] {
  const m = /### Ran Playwright code\n```js\n([\s\S]*?)\n```/.exec(text);
  return (m?.[1] ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('await '));
}

/** Path of the pinned server's CLI (run with this Node, not npx: same code, no download). */
export function mcpCliPath(): string {
  // `cli.js` isn't in the package's exports, but `package.json` is: resolve it beside that.
  const pkg = createRequire(import.meta.url).resolve('@playwright/mcp/package.json');
  return path.join(path.dirname(pkg), 'cli.js');
}

/**
 * Remove volatile text from tool output so identical runs send identical prompts (warm cache):
 * the timestamps in the server's auto-named output files.
 */
export function stabilise(text: string): string {
  return text.replace(/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z/g, '<time>');
}

/** A one-line, ≤ 200-char summary of a tool result for the action log (AI-5). */
export function summarise(r: ToolResult): string {
  const lines = r.text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('```') && !l.startsWith('###'));
  const first = r.ok
    ? (lines.find((l) => /^await /.test(l)) ??
      lines.find((l) => /^\d+\. \[|^Total messages|^- Page URL/.test(l)) ??
      lines[0] ??
      'ok')
    : (lines.find((l) => /^Error/.test(l)) ?? lines[0] ?? 'error');
  const s = first.replace(/\s+/g, ' ');
  return s.length > SUMMARY_MAX ? `${s.slice(0, SUMMARY_MAX - 1)}…` : s;
}

/**
 * One Playwright MCP server per run (AI-2): started lazily, tools checked against the allowlist,
 * one restart after a crash, closed in `finally`. The server runs in its own temp directory, so
 * its auto-saved snapshots, logs and screenshots never land in the user's project.
 */
export class McpSession {
  private client?: Client;
  private transport?: StdioClientTransport;
  private tools: McpTool[] = [];
  private workDir?: string;
  private starting?: Promise<void>;
  private crashes = 0;
  private closed = false;
  /** The current form's action log; every call is appended here. */
  actionLog?: McpCall[];

  constructor(private readonly opts: McpOptions = {}) {}

  /** The server's process id while it runs (tests check it's gone after close). */
  get pid(): number | null {
    return this.transport?.pid ?? null;
  }

  /** Directory the server writes its files to (inside its temp dir). */
  get outputDir(): string | undefined {
    return this.workDir && path.join(this.workDir, 'out');
  }

  /** Start (once) and return the model-facing tools with their live schemas. */
  async modelTools(): Promise<ToolDef[]> {
    await this.ensure();
    return toToolDefs(this.tools);
  }

  /** The names of every tool the server offers (for the report and diagnostics). */
  async serverTools(): Promise<string[]> {
    await this.ensure();
    return this.tools.map((t) => t.name);
  }

  private ensure(): Promise<void> {
    if (this.closed) return Promise.reject(new McpError('the MCP session is closed'));
    if (this.client) return Promise.resolve();
    this.starting ??= this.start().finally(() => (this.starting = undefined));
    return this.starting;
  }

  /** The server has no flag for browser args: they go in a config file in its own work dir. */
  private async configArgs(): Promise<string[]> {
    const args = this.opts.browserArgs ?? [];
    if (args.length === 0 || !this.workDir) return [];
    const file = path.join(this.workDir, 'mcp-config.json');
    await writeFile(file, JSON.stringify({ browser: { launchOptions: { args } } }), 'utf8');
    return ['--config', file];
  }

  private async start(): Promise<void> {
    this.workDir ??= await mkdtemp(path.join(tmpdir(), 'explorer-mcp-'));
    const args = [
      mcpCliPath(),
      '--headless',
      '--isolated',
      '--browser',
      'chromium',
      '--output-dir',
      path.join(this.workDir, 'out'),
      ...(this.opts.storageState ? ['--storage-state', this.opts.storageState] : []),
      ...(await this.configArgs()),
      ...(this.opts.extraArgs ?? []),
    ];
    const transport = new StdioClientTransport({
      command: process.execPath,
      args,
      cwd: this.workDir,
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-2000);
    });
    const client = new Client({ name: 'explorer', version: '0.1.0' });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      this.tools = tools;
      for (const w of checkTools(this.tools)) this.opts.log?.warn(w);
    } catch (err) {
      await client.close().catch(() => undefined);
      if (err instanceof McpError) throw err;
      const tail = stderr.trim().split('\n').slice(-3).join(' | ');
      throw new McpError(
        `could not start ${MCP_VERSION}: ${(err as Error).message}${tail ? ` (${tail})` : ''}`,
        { cause: err },
      );
    }
    transport.onclose = () => {
      if (this.transport === transport && !this.closed) {
        this.crashes += 1;
        this.opts.log?.warn(`the MCP server exited unexpectedly (${this.crashes})`);
        this.client = undefined;
        this.transport = undefined;
      }
    };
    this.client = client;
    this.transport = transport;
    this.opts.log?.debug(`MCP started (${MCP_VERSION}, ${this.tools.length} tools)`);
  }

  /**
   * Call an allowlisted tool. A refused name or a tool error comes back as `ok: false` (the agent
   * passes that to the model); only a dead server throws. Every call goes to the action log.
   */
  async call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const t0 = performance.now();
    const clean = Object.fromEntries(
      Object.entries(args).filter(([k]) => !(STRIPPED_PROPS as readonly string[]).includes(k)),
    );
    let result: ToolResult;
    if (!isAllowed(name)) {
      result = { ok: false, text: `Error: tool ${name} is not allowed`, images: [] };
    } else {
      result = await this.invoke(name, clean);
    }
    const code = result.ok ? codeLines(result.text) : [];
    this.actionLog?.push({
      tool: name,
      args: clean,
      ok: result.ok,
      summary: summarise(result),
      ms: Math.round(performance.now() - t0),
      ...(code.length > 0 && { code }),
    });
    return result;
  }

  private async invoke(name: AllowedTool, args: Record<string, unknown>): Promise<ToolResult> {
    if (!this.client && this.crashes > 1) {
      throw new McpError('the MCP server crashed twice; giving up for this run');
    }
    await this.ensure();
    const client = this.client;
    if (!client) throw new McpError('the MCP server is not running');
    try {
      const r = await client.callTool({ name, arguments: args }, undefined, {
        timeout: CALL_TIMEOUT_MS,
      });
      const parts = (r.content ?? []) as {
        type: string;
        text?: string;
        data?: string;
        mimeType?: string;
      }[];
      return {
        ok: r.isError !== true,
        text: stabilise(
          parts
            .filter((p) => p.type === 'text')
            .map((p) => p.text ?? '')
            .join('\n'),
        ),
        images: parts
          .filter((p) => p.type === 'image' && p.data)
          .map((p) => ({ data: p.data ?? '', mimeType: p.mimeType ?? 'image/png' })),
      };
    } catch (err) {
      // A closed transport means the server died: the next call restarts it (once).
      if (!this.client) {
        throw new McpError(`the MCP server exited during ${name}`, { cause: err });
      }
      return { ok: false, text: `Error: ${(err as Error).message}`, images: [] };
    }
  }

  /** Close the client, stop the server and remove its temp directory. Safe to call twice. */
  async close(): Promise<void> {
    this.closed = true;
    const { client, transport, workDir } = this;
    this.client = undefined;
    this.transport = undefined;
    await client?.close().catch(() => undefined);
    const pid = transport?.pid;
    if (pid) {
      try {
        process.kill(pid, 0);
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
    if (workDir) await rm(workDir, { recursive: true, force: true });
  }
}
