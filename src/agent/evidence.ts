import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FormResult } from '../core/types.js';
import type { AgentMcp } from './mcp.js';
import { pageUrlOf, snapshotYaml, trimSnapshot } from './snapshot.js';
import {
  BLOCKED_ERROR,
  BLOCKED_LABEL,
  isBlockedRequest,
  isLocalOnlyScope,
} from '../core/netguard.js';

/** What the page had done just before a submit; evidence keeps only what came after. */
export interface Mark {
  /** Highest network request number so far (numbers are session-wide). */
  lastRequest: number;
  /** Console errors so far (read with `all: true`, so a navigation doesn't reset it). */
  consoleErrors: number;
}

export type Evidence = FormResult['evidence'];

/** One `N. [METHOD] url => [status] text` line of browser_network_requests. */
export interface RequestEntry {
  n: number;
  method: string;
  url: string;
  /** HTTP status, or undefined when the request failed without one. */
  status?: number;
  line: string;
}

/**
 * A request the browser's host rule stopped: the scope is local-only, the host isn't allowed and
 * there is no HTTP status (MCP's list doesn't always carry the network error text).
 */
export function isBlockedEntry(r: RequestEntry, allowedDomains: readonly string[]): boolean {
  if (r.status !== undefined || !isLocalOnlyScope(allowedDomains)) return false;
  return isBlockedRequest(r.url, BLOCKED_ERROR, allowedDomains);
}

export const SNAPSHOT_EXCERPT_CHARS = 2000;
const WAIT_MS = 2000;
const POLL_MS = 250;

export function parseRequests(text: string): RequestEntry[] {
  const out: RequestEntry[] = [];
  for (const m of text.matchAll(/^(\d+)\. \[(\w+)\] (\S+) => \[([^\]]*)\](.*)$/gm)) {
    const status = /^\d{3}$/.test(m[4] ?? '') ? Number(m[4]) : undefined;
    out.push({
      n: Number(m[1]),
      method: m[2] ?? '',
      url: m[3] ?? '',
      ...(status !== undefined && { status }),
      line: `[${m[2]}] ${m[3]} => [${m[4]}]${m[5] ?? ''}`.trim(),
    });
  }
  return out;
}

/**
 * The entries of browser_console_messages after its `Total messages` line. `console.error` and
 * failed loads come as `[ERROR] …` lines; uncaught exceptions and rejections come as a bare
 * `TypeError: …` line with indented `at …` lines, and are returned as
 * `[uncaught] TypeError: … at <first frame>`. Warnings and other levels are dropped.
 */
export function parseConsole(text: string): string[] {
  const lines = text.split('\n');
  const startAt = lines.findIndex((l) => /^Total messages:/.test(l));
  const entries: string[][] = [];
  for (const l of lines.slice(startAt + 1)) {
    if (!l.trim() || l.startsWith('### ')) continue;
    if (/^\s/.test(l) && entries.length) entries.at(-1)?.push(l.trim());
    else entries.push([l.trim()]);
  }
  return entries.flatMap(([first = '', ...rest]) => {
    if (first.startsWith('[ERROR]')) return [first];
    if (first.startsWith('[')) return [];
    const frame = rest.find((r) => r.startsWith('at '));
    return [`[uncaught] ${first}${frame ? ` ${frame}` : ''}`];
  });
}

/** Run orchestrator calls outside the form's action log. */
export async function quiet<T>(mcp: AgentMcp, fn: () => Promise<T>): Promise<T> {
  const saved = mcp.actionLog;
  mcp.actionLog = undefined;
  try {
    return await fn();
  } finally {
    mcp.actionLog = saved;
  }
}

const requests = async (mcp: AgentMcp) =>
  parseRequests((await mcp.call('browser_network_requests', { static: false, all: true })).text);
const consoleErrors = async (mcp: AgentMcp) =>
  parseConsole((await mcp.call('browser_console_messages', { level: 'error', all: true })).text);

/** Note the request number and console count just before a submit (outside the action log). */
export function markBefore(mcp: AgentMcp): Promise<Mark> {
  return quiet(mcp, async () => ({
    lastRequest: Math.max(0, ...(await requests(mcp)).map((r) => r.n)),
    consoleErrors: (await consoleErrors(mcp)).length,
  }));
}

/** Status and alert texts anywhere on the page (form messages), refs and cursor hints removed. */
export function pageMessages(yaml: string): string[] {
  return yaml
    .split('\n')
    .filter((l) => /^\s*- (status|alert)\b.*:\s*\S/.test(l))
    .map((l) => clean(l).trim());
}

/** A snapshot without refs and cursor hints: stable across runs and easier to read. */
export const clean = (yaml: string): string =>
  yaml.replace(/ \[ref=\w+\]| \[cursor=\w+\]| \[active\]/g, '');

/**
 * The snapshot excerpt for the judge: the page's status/alert messages first, then the region
 * around the form (or `main`), refs removed, at most 2,000 characters.
 */
export function excerptOf(yaml: string, anchors: readonly string[]): string {
  const msgs = pageMessages(yaml);
  const head = msgs.length ? `${msgs.join('\n')}\n---\n` : '';
  const room = Math.max(200, SNAPSHOT_EXCERPT_CHARS - head.length);
  const body = trimSnapshot(clean(yaml), anchors, { before: 10, after: 60, maxChars: room });
  return `${head}${body}`.slice(0, SNAPSHOT_EXCERPT_CHARS);
}

export interface CollectOptions {
  anchors: readonly string[];
  /** The scope's allowed domains: requests the local-only host rule stopped are labelled. */
  allowedDomains?: readonly string[];
  sleep?: (ms: number) => Promise<void>;
  waitMs?: number;
}

/**
 * Evidence after a submit (AI-3), all outside the action log: wait up to 2 s for the requests the
 * submit started to settle (new entries seen and the list unchanged between two reads), then keep
 * only requests numbered after the mark and console errors after the mark's count. This is what
 * stops a page-load failure (bug-zoo B03 on `/products/:id`) being blamed on the form. Then the
 * final URL and a snapshot excerpt.
 */
export function collectEvidence(
  mcp: AgentMcp,
  since: Mark,
  opts: CollectOptions,
): Promise<Evidence> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const waitMs = opts.waitMs ?? WAIT_MS;
  return quiet(mcp, async () => {
    let fresh: RequestEntry[];
    let previous = '';
    for (let waited = 0; ; waited += POLL_MS) {
      fresh = (await requests(mcp)).filter((r) => r.n > since.lastRequest);
      const now = fresh.map((r) => r.line).join('\n');
      if ((fresh.length > 0 && now === previous) || waited >= waitMs) break;
      previous = now;
      await sleep(POLL_MS);
    }
    const errors = (await consoleErrors(mcp)).slice(since.consoleErrors);
    const snap = await mcp.call('browser_snapshot', {});
    const yaml = snapshotYaml(snap.text);
    const blocked = (r: RequestEntry) => isBlockedEntry(r, opts.allowedDomains ?? []);
    const submit = fresh.find((r) => r.method !== 'GET') ?? fresh[0];
    const url = pageUrlOf(snap.text);
    return {
      ...(submit?.status !== undefined && { status: submit.status }),
      ...(url !== undefined && { url }),
      requests: fresh.map((r) => (blocked(r) ? `${r.line} (${BLOCKED_LABEL})` : r.line)),
      failedRequests: fresh
        .filter((r) => !blocked(r) && (r.status === undefined || r.status >= 400))
        .map((r) => r.line),
      consoleErrors: errors,
      ...(yaml && { snapshotExcerpt: excerptOf(yaml, opts.anchors) }),
    };
  });
}

/** Folder under the report dir for screenshots (same as the page checks; cleaned per run). */
const ASSETS = 'assets';

/**
 * Screenshot the page through MCP's `browser_take_screenshot` (outside the action log) and save
 * it as `<outDir>/assets/<name>.png`. Returns the report-relative path, or undefined when the
 * tool is missing, fails or returns no image (screenshots are optional evidence).
 */
export async function screenshotTo(
  mcp: AgentMcp,
  outDir: string,
  name: string,
): Promise<string | undefined> {
  try {
    const r = await quiet(mcp, () => mcp.call('browser_take_screenshot', { type: 'png' }));
    const img = r.ok ? r.images.find((i) => i.mimeType === 'image/png') : undefined;
    if (!img) return undefined;
    await mkdir(path.join(outDir, ASSETS), { recursive: true });
    await writeFile(path.join(outDir, ASSETS, `${name}.png`), Buffer.from(img.data, 'base64'));
    return `${ASSETS}/${name}.png`;
  } catch {
    return undefined;
  }
}
