import { LlmError } from '../core/errors.js';

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

export interface RetryOptions {
  tries?: number;
  maxWaitMs?: number;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onRetry?: (err: LlmError, waitMs: number, attempt: number) => void;
}

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** True for errors worth retrying: 429/5xx and network failures (no status), not daily quotas. */
export function isRetryable(err: unknown): err is LlmError {
  if (!(err instanceof LlmError) || err.dailyQuota) return false;
  return err.status === undefined || RETRY_STATUS.has(err.status);
}

/**
 * Call `fn`, retrying retryable failures: wait the provider's Retry-After/RetryInfo when given,
 * else `1000 × 2^n`, both capped at `maxWaitMs`, plus 0–250 ms jitter. At most `tries` calls.
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const { tries = 3, maxWaitMs = 20_000, sleep = realSleep, random = Math.random } = opts;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt + 1 >= tries || !isRetryable(err)) throw err;
      const base = Math.min(maxWaitMs, err.retryAfterMs ?? 1000 * 2 ** attempt);
      const wait = base + Math.floor(random() * 250);
      opts.onRetry?.(err, wait, attempt + 1);
      await sleep(wait);
    }
  }
}

/**
 * At most `maxRpm` calls in any 60 s window (0 = no limit), so a free-tier quota (15 RPM for
 * gemini-3.1-flash-lite) is never hit in the first place. Callers queue in order.
 */
export class RpmLimiter {
  private readonly starts: number[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly maxRpm: number,
    private readonly clock: { now(): number; sleep(ms: number): Promise<void> } = {
      now: () => performance.now(),
      sleep: realSleep,
    },
  ) {}

  /** Resolve when one more call may start. */
  acquire(): Promise<void> {
    if (this.maxRpm <= 0) return Promise.resolve();
    const next = this.queue.then(async () => {
      for (;;) {
        const now = this.clock.now();
        while (this.starts.length && now - (this.starts[0] ?? 0) >= 60_000) this.starts.shift();
        if (this.starts.length < this.maxRpm) {
          this.starts.push(now);
          return;
        }
        await this.clock.sleep(60_000 - (now - (this.starts[0] ?? now)));
      }
    });
    this.queue = next;
    return next;
  }
}
