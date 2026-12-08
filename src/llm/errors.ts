import { LlmError } from '../core/errors.js';
import { redact } from './redact.js';

/** Seconds from a `Retry-After` header value or a Gemini `RetryInfo.retryDelay` ("17s", "0.5s"). */
export function parseRetryAfter(text: string | null | undefined): number | undefined {
  if (!text) return undefined;
  const delay = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(text);
  if (delay?.[1]) return Math.round(Number(delay[1]) * 1000);
  if (/^\s*\d+(?:\.\d+)?\s*$/.test(text)) return Math.round(Number(text) * 1000);
  return undefined;
}

/** True for a 429 whose quota is per day (Gemini quota ids like `…PerDayPerProject…`). */
export function isDailyQuota(status: number | undefined, text: string): boolean {
  return status === 429 && /per ?day/i.test(text);
}

/**
 * Turn any provider SDK error into an `LlmError` whose message is redacted (no key values, no
 * key-shaped strings, never headers) and carries the facts the retry policy needs.
 */
export function toLlmError(
  err: unknown,
  provider: string,
  secrets: readonly (string | undefined)[],
  retryAfterHeader?: string | null,
): LlmError {
  if (err instanceof LlmError) return err;
  const e = err as { status?: unknown; message?: unknown; name?: unknown };
  const status = typeof e.status === 'number' ? e.status : undefined;
  const raw = typeof e.message === 'string' ? e.message : String(err);
  const message = redact(raw, secrets).slice(0, 500);
  const retryAfterMs = parseRetryAfter(retryAfterHeader) ?? parseRetryAfter(raw);
  return new LlmError(`${provider}${status ? ` ${status}` : ''}: ${message}`, status, {
    ...(retryAfterMs !== undefined && { retryAfterMs }),
    dailyQuota: isDailyQuota(status, raw),
  });
}
