import { mkdir, readdir, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { ConfigError } from '../core/errors.js';

/** Folder under the report dir that holds screenshots and traces. */
export const ASSETS_DIR = 'assets';
const EVIDENCE_FILE = /\.(png|zip)$/i;

/** Where a page's evidence went, as forward-slash paths relative to the report dir. */
export interface EvidencePaths {
  screenshot?: string;
  trace?: string;
}

/** Start recording a trace (screenshots + DOM snapshots) for the context of one page visit. */
export async function startEvidence(context: BrowserContext): Promise<void> {
  await context.tracing.start({ screenshots: true, snapshots: true });
}

const RELOAD_TIMEOUT_MS = 15_000;
const RELOAD_SETTLE_MS = 2000;

/** Options for `finishEvidence`. */
export interface EvidenceOptions {
  /** The page crashed: screenshot it as it is (if possible) instead of reloading it. */
  crashed?: boolean;
}

/**
 * Put the page back in its first-load state for the screenshot: the crawler's interactions can
 * leave menus open or views swapped. Navigation is capped; network idle is waited for briefly
 * only (pitfall #1: polling pages never go idle).
 */
async function reloadForScreenshot(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: 'load', timeout: RELOAD_TIMEOUT_MS });
  await page.waitForLoadState('networkidle', { timeout: RELOAD_SETTLE_MS }).catch(() => undefined);
}

/**
 * CHK-6: if the page has issues, save the trace to `assets/<pageId>.zip` (the visit as it
 * happened, interactions included), then reload the page to its first-load state and save a
 * full-page screenshot to `assets/<pageId>.png`, and set the record's paths. A crashed page is
 * not reloaded. Without issues, stop tracing without saving anything (traces are large).
 * Returns the paths that were written.
 */
export async function finishEvidence(
  context: BrowserContext,
  page: Page,
  record: { id: string; url: string; screenshot?: string; trace?: string },
  hasIssues: boolean,
  outDir: string,
  opts: EvidenceOptions = {},
): Promise<EvidencePaths> {
  if (!hasIssues) {
    await context.tracing.stop();
    return {};
  }
  const dir = path.join(outDir, ASSETS_DIR);
  await mkdir(dir, { recursive: true });
  const out: EvidencePaths = {};
  // The trace first, so the reload below is not part of it.
  await context.tracing.stop({ path: path.join(dir, `${record.id}.zip`) });
  out.trace = `${ASSETS_DIR}/${record.id}.zip`;
  try {
    if (!opts.crashed && !page.isClosed()) await reloadForScreenshot(page, record.url);
    await page.screenshot({ fullPage: true, path: path.join(dir, `${record.id}.png`) });
    out.screenshot = `${ASSETS_DIR}/${record.id}.png`;
  } catch {
    // The page crashed, closed or would not reload: the trace is still there.
  }
  if (out.screenshot) record.screenshot = out.screenshot;
  record.trace = out.trace;
  return out;
}

/**
 * Refuse an output dir whose cleanup could hit something precious: the repo root (cwd), the home
 * directory or the filesystem root. Throws `ConfigError` (exit 2).
 */
export function assertSafeOutDir(
  outDir: string,
  { cwd = process.cwd(), home = os.homedir() }: { cwd?: string; home?: string } = {},
): void {
  const dir = path.resolve(cwd, outDir);
  const refuse = (what: string) =>
    new ConfigError(
      `report.outDir resolves to ${what} (${dir}); choose a dedicated folder such as report/.`,
    );
  if (dir === path.parse(dir).root) throw refuse('the filesystem root');
  if (dir === path.resolve(home)) throw refuse('the home directory');
  if (dir === path.resolve(cwd)) throw refuse('the repository root');
}

/**
 * Remove the previous run's evidence: only `*.png` and `*.zip` files directly inside
 * `<outDir>/assets` (no recursion, no other files, no folders). Checks `assertSafeOutDir` first.
 * Returns how many files were removed.
 */
export async function cleanAssets(
  outDir: string,
  opts: { cwd?: string; home?: string } = {},
): Promise<number> {
  assertSafeOutDir(outDir, opts);
  const dir = path.join(path.resolve(opts.cwd ?? process.cwd(), outDir), ASSETS_DIR);
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0; // nothing to clean yet
  }
  let removed = 0;
  for (const e of entries) {
    if (!e.isFile() || !EVIDENCE_FILE.test(e.name)) continue;
    await unlink(path.join(dir, e.name));
    removed += 1;
  }
  return removed;
}
