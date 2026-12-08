import type { Page } from 'playwright';
import type { Finding } from '../core/types.js';
import { pathOf } from '../core/url.js';

/** The navigation-timing fields kept as evidence, in ms from navigation start (rounded). */
export interface NavTiming {
  responseStart: number;
  responseEnd: number;
  domContentLoaded: number;
  loadEventEnd: number;
  transferSize: number;
}

/** Read the page's `PerformanceNavigationTiming`; undefined if the browser has none. */
export async function readNavTiming(page: Page): Promise<NavTiming | undefined> {
  // No named helpers inside the page function: tsx/esbuild would wrap them in `__name()`, which
  // doesn't exist in the browser. Raw numbers come back; rounding happens here.
  const raw = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] as
      PerformanceNavigationTiming | undefined;
    return nav
      ? [
          nav.startTime,
          nav.responseStart,
          nav.responseEnd,
          nav.domContentLoadedEventEnd,
          nav.loadEventEnd,
          nav.transferSize,
        ]
      : undefined;
  });
  if (!raw) return undefined;
  const [start = 0, responseStart = 0, responseEnd = 0, dcl = 0, loadEnd = 0, size = 0] = raw;
  const ms = (n: number) => Math.round(n - start);
  return {
    responseStart: ms(responseStart),
    responseEnd: ms(responseEnd),
    domContentLoaded: ms(dcl),
    loadEventEnd: loadEnd > 0 ? ms(loadEnd) : 0,
    transferSize: size,
  };
}

/**
 * Load time from navigation timing (`loadEventEnd − navigationStart`), or the wall-clock time
 * around `goto` when timing is missing or the load event hasn't finished.
 */
export function loadMsFrom(nav: NavTiming | undefined, wallClockMs: number): number {
  return nav && nav.loadEventEnd > 0 ? nav.loadEventEnd : wallClockMs;
}

/** CHK-4: a page slower than `slowPageMs` becomes `slow-page`, with the timing as evidence. */
export function checkTiming(
  record: { url: string; loadMs: number },
  nav: NavTiming | undefined,
  slowPageMs: number,
): Finding[] {
  if (record.loadMs <= slowPageMs) return [];
  const path = pathOf(record.url);
  return [
    {
      type: 'slow-page',
      title: `Slow page: ${path} (${record.loadMs} ms)`,
      message: `${path} took ${record.loadMs} ms to load (threshold ${slowPageMs} ms).`,
      evidence: {
        url: record.url,
        loadMs: record.loadMs,
        slowPageMs,
        ...(nav !== undefined && { timing: nav }),
      },
    },
  ];
}
