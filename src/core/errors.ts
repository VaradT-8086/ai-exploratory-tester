import type { StopReason } from './budget.js';

/** Stable machine-readable codes, so callers can branch without `instanceof` across module copies. */
export type ErrorCode = 'BUDGET_EXCEEDED' | 'CONFIG' | 'MCP' | 'LLM';

/** Base class for every error the explorer throws on purpose. */
export class ExplorerError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** A run budget (time, pages or LLM calls) ran out. */
export class BudgetExceeded extends ExplorerError {
  constructor(
    readonly reason: StopReason,
    options?: ErrorOptions,
  ) {
    super('BUDGET_EXCEEDED', `Budget exceeded: ${reason}`, options);
  }
}

/** Invalid configuration or CLI usage; the CLI maps it to exit code 2. */
export class ConfigError extends ExplorerError {
  constructor(
    message: string,
    readonly issues: string[] = [],
    options?: ErrorOptions,
  ) {
    super('CONFIG', message, options);
  }
}

/** The Playwright MCP server failed or returned an unusable result. */
export class McpError extends ExplorerError {
  constructor(message: string, options?: ErrorOptions) {
    super('MCP', message, options);
  }
}

/** Extra facts about a failed LLM call, used by the retry policy. */
export interface LlmErrorInfo extends ErrorOptions {
  /** The provider asked us to wait this long before retrying (Retry-After / RetryInfo). */
  retryAfterMs?: number;
  /** A per-day quota is exhausted: retrying today is pointless. */
  dailyQuota?: boolean;
}

/** An LLM provider call failed. The message must never contain request headers or keys. */
export class LlmError extends ExplorerError {
  readonly retryAfterMs?: number;
  readonly dailyQuota: boolean;

  constructor(
    message: string,
    readonly status?: number,
    { retryAfterMs, dailyQuota = false, ...options }: LlmErrorInfo = {},
  ) {
    super('LLM', message, options);
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
    this.dailyQuota = dailyQuota;
  }
}
