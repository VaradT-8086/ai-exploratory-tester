import type { Budget } from '../core/budget.js';
import { BudgetExceeded } from '../core/errors.js';
import type { LlmUsage } from '../core/types.js';
import { costUsd } from './pricing.js';

/**
 * Counts LLM calls, cache hits and tokens, estimates the cost and enforces `maxLlmCalls` through
 * the run's Budget. Cache hits cost nothing but still use the call budget (see Budget.tickLlm).
 */
export class Meter {
  private calls = 0;
  private hits = 0;
  private input = 0;
  private output = 0;
  private cost = 0;
  private readonly unpriced = new Set<string>();

  constructor(
    private readonly budget: Budget,
    /** The run's start: decides which dated price applies. */
    private readonly at: Date = new Date(),
    private readonly warn: (msg: string) => void = () => undefined,
  ) {}

  /** Throw BudgetExceeded when the call budget is used up; otherwise count one more call. */
  assertBudget(): void {
    if (this.budget.exhausted() === 'max-llm-calls') throw new BudgetExceeded('max-llm-calls');
    this.budget.tickLlm();
  }

  /** Record a finished call: a cache hit (free) or a real call with its token usage. */
  record(usage: { input: number; output: number }, model: string, cached: boolean): void {
    if (cached) {
      this.hits += 1;
      return;
    }
    this.calls += 1;
    this.input += usage.input;
    this.output += usage.output;
    const c = costUsd(model, usage, this.at);
    if (c === undefined) {
      if (!this.unpriced.has(model)) this.warn(`no price for model ${model}; cost counted as $0`);
      this.unpriced.add(model);
    } else this.cost += c;
  }

  /** The totals for `RunResult.llm`. */
  usage(): LlmUsage {
    return {
      calls: this.calls,
      cacheHits: this.hits,
      inputTokens: this.input,
      outputTokens: this.output,
      estCostUsd: Math.round(this.cost * 1e6) / 1e6,
    };
  }
}
