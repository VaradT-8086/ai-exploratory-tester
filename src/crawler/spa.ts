import type { Frame, Page } from 'playwright';
import { shortHash } from '../core/hash.js';

/** Records main-frame navigations, including History API changes (CR-6). */
export interface SpaTracker {
  /** Main-frame URLs navigated to since the last `reset()`, in order. */
  changes(): string[];
  reset(): void;
  dispose(): void;
}

/** Start recording main-frame `framenavigated` events (pushState, hash changes and loads). */
export function trackSpa(page: Page): SpaTracker {
  const urls: string[] = [];
  const onNav = (frame: Frame): void => {
    if (frame === page.mainFrame()) urls.push(frame.url());
  };
  page.on('framenavigated', onNav);
  return {
    changes: () => [...urls],
    reset: () => {
      urls.length = 0;
    },
    dispose: () => {
      page.off('framenavigated', onNav);
    },
  };
}

/**
 * The `role "name"` lines of an aria snapshot, with attributes (`[level=2]`, `[selected]`) and
 * unnamed nodes dropped. Plain text such as "Loading…" isn't an accessible name, so a view that is
 * still loading gets the same key as the finished one.
 */
export function namedLines(snapshot: string): string[] {
  const out: string[] = [];
  for (const line of snapshot.split('\n')) {
    const m = /^(\s*)- ([\w-]+) ("(?:[^"\\]|\\.)*")/.exec(line);
    if (m) out.push(`${m[1]}${m[2]} ${m[3]}`);
  }
  return out;
}

/**
 * SPA state key: a short hash of the accessible names in the `main` landmark (or `body` when
 * there is none). Used to tell apart SPA states that share a normalised URL (hash routes).
 */
export async function stateKey(page: Page): Promise<string> {
  const main = page.locator('main, [role="main"]').first();
  const root = (await main.count()) > 0 ? main : page.locator('body');
  const snapshot = await root.ariaSnapshot({ timeout: 2000 });
  return shortHash(namedLines(snapshot).join('\n'));
}
