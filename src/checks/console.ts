import type { Finding } from '../core/types.js';
import type { PageEvents } from './attach.js';
import { isApiRequest } from './network.js';

const MAX_STACK_LINES = 12;
const MAX_TITLE = 100;
// Chromium logs this for every resource that fails. Where another check already reports the same
// URL (the page's own document, or an API call), the console line is the same event twice.
const FAILED_RESOURCE = /^Failed to load resource\b/;
// First `http(s)://…:line:col` in a V8 stack frame.
const FRAME_URL = /(https?:\/\/[^\s()]+?):\d+:\d+/;

/** The page's own document: its URL and the status it was served with. */
export interface DocumentInfo {
  url: string;
  status: number;
}

/**
 * URLs whose failure another check reports (the document if ≥ 400, fetch/xhr failures) or that
 * the browser's host rule blocked.
 */
function reportedElsewhere(doc: DocumentInfo, events: PageEvents): Set<string> {
  const urls = new Set<string>();
  if (doc.status >= 400) urls.add(doc.url);
  for (const r of events.responses) if (isApiRequest(r.resourceType)) urls.add(r.url);
  for (const f of events.failedRequests) if (isApiRequest(f.resourceType)) urls.add(f.url);
  // Stopped by the browser's host rule (local-only scope): not the app's failure.
  for (const u of events.blocked ?? []) urls.add(u);
  return urls;
}

function sameUrl(a: string, b: string): boolean {
  return a.replace(/\/$/, '') === b.replace(/\/$/, '');
}

function clip(s: string, n: number): string {
  const line = s.split('\n')[0] ?? '';
  return line.length > n ? `${line.slice(0, n - 1)}…` : line;
}

/**
 * CHK-3 (console): `console.error` messages become `console-error`. Messages containing any
 * `ignore` string (in the text or the source URL) are dropped, and so are "Failed to load
 * resource" lines for URLs another check already reports or the host rule blocked. Repeats within a page count once.
 */
export function checkConsole(
  doc: DocumentInfo,
  events: PageEvents,
  ignore: readonly string[],
): Finding[] {
  const covered = [...reportedElsewhere(doc, events)];
  const seen = new Set<string>();
  const out: Finding[] = [];
  for (const m of events.consoleMessages) {
    const where = m.locationUrl ?? '';
    if (ignore.some((s) => m.text.includes(s) || where.includes(s))) continue;
    if (FAILED_RESOURCE.test(m.text) && covered.some((u) => sameUrl(u, where))) continue;
    const key = `${m.text}|${where}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      type: 'console-error',
      title: `Console error: ${clip(m.text, MAX_TITLE)}`,
      message: m.text,
      evidence: {
        text: m.text,
        ...(m.locationUrl !== undefined && { url: m.locationUrl }),
        ...(m.action !== undefined && { action: m.action }),
      },
    });
  }
  return out;
}

/** The script URL of the top stack frame, if the stack has one. */
export function topFrameUrl(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  for (const line of stack.split('\n').slice(1)) {
    const m = FRAME_URL.exec(line);
    if (m?.[1]) return m[1];
  }
  return undefined;
}

/**
 * CHK-3 (exceptions): uncaught exceptions and unhandled rejections become `page-exception`, with
 * the stack. The message is `Name: message`, so `TypeError` is searchable. Repeats within a page
 * (the crawler re-loads it between interactions) count once.
 */
export function checkExceptions(events: PageEvents): Finding[] {
  const seen = new Set<string>();
  const out: Finding[] = [];
  for (const e of events.pageErrors) {
    const message = `${e.name}: ${e.message}`;
    const source = topFrameUrl(e.stack);
    const key = `${message}|${source ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      type: 'page-exception',
      title: `Uncaught ${clip(message, MAX_TITLE)}`,
      message,
      evidence: {
        name: e.name,
        message: e.message,
        ...(e.stack !== undefined && {
          stack: e.stack.split('\n').slice(0, MAX_STACK_LINES).join('\n'),
        }),
        ...(source !== undefined && { source }),
        ...(e.action !== undefined && { action: e.action }),
      },
    });
  }
  return out;
}
