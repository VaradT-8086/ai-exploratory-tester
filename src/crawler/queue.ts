import type { ReachKind } from '../core/types.js';
import { normalise, patternOf } from '../core/url.js';

/** One page waiting to be visited. */
export interface QueueItem {
  /** URL to open. Kept raw (hash included) so hash-routed SPA states can be re-opened. */
  url: string;
  depth: number;
  parentId?: string;
  reachedBy: { kind: ReachKind; label: string };
  /** SPA state key; set only when the state isn't identified by the normalised URL alone. */
  stateKey?: string;
}

export interface QueueLimits {
  maxDepth: number;
  maxPages: number;
  maxPerPattern: number;
}

export type SkipReason = 'duplicate' | 'max-depth' | 'max-pages' | 'pattern-cap';

export interface Skipped {
  url: string;
  reason: SkipReason;
  /** The page the URL was found on (for the broken-link check's referrer). */
  parentId?: string;
}

/** Dedupe key: the normalised URL, plus `|stateKey` for SPA states the URL doesn't identify. */
export function dedupeKey(url: string, stateKey?: string): string {
  const n = normalise(url);
  return stateKey ? `${n}|${stateKey}` : n;
}

/**
 * Pattern used for the per-pattern cap. Hash routes (`/#/products/3`) get their own pattern,
 * since `patternOf` ignores the fragment and would otherwise lump every hash route together.
 */
export function capPattern(url: string): string {
  const u = new URL(url);
  const base = patternOf(u.href);
  return u.hash.startsWith('#/') ? `${base}#${patternOf(u.hash.slice(1))}` : base;
}

/**
 * Deterministic FIFO crawl queue with dedupe and the depth, page and per-pattern limits.
 * Limits are checked in a fixed order (duplicate → depth → pages → pattern) so the skip reason
 * for a given push is always the same.
 */
export class CrawlQueue {
  private readonly items: QueueItem[] = [];
  private head = 0;
  private readonly keys = new Set<string>();
  private readonly perPattern = new Map<string, number>();
  private readonly skips: Skipped[] = [];
  private accepted = 0;

  constructor(private readonly limits: QueueLimits) {}

  /** Enqueue an item; returns false (and records why) if it is skipped. */
  push(item: QueueItem): boolean {
    let key: string;
    try {
      key = dedupeKey(item.url, item.stateKey);
    } catch {
      return false; // unparseable URL: nothing to visit
    }
    const reason = this.check(key, item);
    if (reason) {
      // Duplicates are the normal case and would swamp the list; only limit skips are kept.
      if (reason !== 'duplicate') {
        this.skips.push({
          url: normalise(item.url),
          reason,
          ...(item.parentId !== undefined && { parentId: item.parentId }),
        });
      }
      return false;
    }
    this.keys.add(key);
    const pattern = capPattern(item.url);
    this.perPattern.set(pattern, (this.perPattern.get(pattern) ?? 0) + 1);
    this.accepted += 1;
    this.items.push(item);
    return true;
  }

  /**
   * Enqueue items found in one discovery step. They are sorted by normalised URL first, so the
   * order doesn't depend on DOM order or timing (the tie-break rule). Returns how many were added.
   */
  pushBatch(items: readonly QueueItem[]): number {
    const keyed = items.flatMap((item) => {
      try {
        return [{ item, sortKey: dedupeKey(item.url, item.stateKey) }];
      } catch {
        return [];
      }
    });
    keyed.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
    let added = 0;
    for (const { item } of keyed) if (this.push(item)) added += 1;
    return added;
  }

  /** The next item in FIFO order, or undefined when the queue is empty. */
  next(): QueueItem | undefined {
    if (this.head >= this.items.length) return undefined;
    const item = this.items[this.head];
    this.head += 1;
    return item;
  }

  /** True if this dedupe key has been accepted or marked seen. */
  seen(key: string): boolean {
    return this.keys.has(key);
  }

  /** Mark a key as seen without enqueueing it (e.g. a visited page's own SPA state). */
  markSeen(key: string): void {
    this.keys.add(key);
  }

  /** Items still waiting. */
  get size(): number {
    return this.items.length - this.head;
  }

  /** In-scope URLs that were found but not queued because of a limit, in discovery order. */
  skipped(): readonly Skipped[] {
    return this.skips;
  }

  private check(key: string, item: QueueItem): SkipReason | null {
    if (this.keys.has(key)) return 'duplicate';
    if (item.depth > this.limits.maxDepth) return 'max-depth';
    if (this.accepted >= this.limits.maxPages) return 'max-pages';
    if ((this.perPattern.get(capPattern(item.url)) ?? 0) >= this.limits.maxPerPattern) {
      return 'pattern-cap';
    }
    return null;
  }
}
