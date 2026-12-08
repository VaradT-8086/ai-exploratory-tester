import type { RunResult } from './types.js';

/** Why a budget stopped the run: any `RunResult['stopReason']` except `'done'` and `'interrupted'`. */
export type StopReason = Exclude<RunResult['stopReason'], 'done' | 'interrupted'>;

export interface BudgetLimits {
  maxPages: number;
  maxRunMs: number;
  maxLlmCalls: number;
  /** Monotonic clock in ms; injectable for tests. Defaults to `performance.now()`. */
  now?: () => number;
}

/** Tracks time, page and LLM-call budgets for one run. */
export class Budget {
  private readonly now: () => number;
  private readonly deadline: number;
  private pageCount = 0;
  private llmCount = 0;

  constructor(private readonly limits: BudgetLimits) {
    this.now = limits.now ?? (() => performance.now());
    this.deadline = this.now() + limits.maxRunMs;
  }

  /** Count one visited page. */
  tickPage(): void {
    this.pageCount += 1;
  }

  /** Count one LLM call (cache hits included; they still consume the call budget). */
  tickLlm(): void {
    this.llmCount += 1;
  }

  /** Pages counted so far. */
  get pages(): number {
    return this.pageCount;
  }

  /** LLM calls counted so far. */
  get llmCalls(): number {
    return this.llmCount;
  }

  /**
   * The first exhausted budget, or null. The order is fixed (time → pages → LLM calls)
   * so the stop reason is deterministic when several run out at once.
   */
  exhausted(): StopReason | null {
    if (this.now() >= this.deadline) return 'max-time';
    if (this.pageCount >= this.limits.maxPages) return 'max-pages';
    if (this.llmCount >= this.limits.maxLlmCalls) return 'max-llm-calls';
    return null;
  }

  /** Milliseconds left before the deadline, never negative. */
  remainingMs(): number {
    return Math.max(0, this.deadline - this.now());
  }
}
