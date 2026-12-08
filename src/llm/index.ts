import path from 'node:path';
import type { ResolvedConfig } from '../config/load.js';
import type { Logger } from '../core/logger.js';
import { cachedProvider, LlmCache } from './cache.js';
import type { Meter } from './meter.js';
import { createProvider, type LlmProvider } from './provider.js';
import { RpmLimiter, withRetry } from './retry.js';

export type { ChatReply, ChatRequest, LlmProvider, Msg, ToolCall, ToolDef } from './provider.js';
export { FakeProvider } from './fake.js';
export { Meter } from './meter.js';

/** The providers the agent uses: `main` for plan and act, `judge` for verdicts. */
export interface Llm {
  main: LlmProvider;
  judge: LlmProvider;
}

export interface BuildLlmOptions {
  meter: Meter;
  /** Resolves `llm.cacheDir`. */
  cwd: string;
  env?: NodeJS.ProcessEnv;
  logger?: Pick<Logger, 'debug' | 'warn'>;
  /** Make the raw provider for a model (tests pass FakeProviders). Default: createProvider. */
  create?: (model: string) => LlmProvider;
  limiter?: RpmLimiter;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * `cached(retry(limited(provider)))` for the main model and the judge model, sharing one cache,
 * meter and rate limiter (the free-tier quota is per project). The judge uses smartJudgeModel
 * only with `--smart`.
 */
export function buildLlm(llm: ResolvedConfig['llm'], opts: BuildLlmOptions): Llm {
  const create = opts.create ?? ((model: string) => createProvider(llm, model, opts.env));
  const limiter = opts.limiter ?? new RpmLimiter(llm.maxRpm);
  const cache = new LlmCache(path.resolve(opts.cwd, llm.cacheDir), llm.cache);
  const endpoint = llm.baseURL ? new URL(llm.baseURL).host : undefined;

  const wrap = (model: string): LlmProvider => {
    const raw = create(model);
    const limited: LlmProvider = {
      name: raw.name,
      model: raw.model,
      chat: (req) =>
        withRetry(
          async () => {
            await limiter.acquire();
            return raw.chat(req);
          },
          {
            ...(opts.sleep && { sleep: opts.sleep }),
            onRetry: (err, ms, n) =>
              opts.logger?.warn(`LLM ${req.purpose} retry ${n} in ${ms} ms: ${err.message}`),
          },
        ),
    };
    return cachedProvider(
      limited,
      cache,
      opts.meter,
      { provider: raw.name, model: raw.model, ...(endpoint && { endpoint }) },
      {
        onMiss: (key, req) =>
          opts.logger?.debug(
            `LLM cache miss ${req.purpose} ${req.promptVersion} ${key.slice(0, 12)}`,
          ),
      },
    );
  };

  const main = wrap(llm.model);
  const judgeModel = llm.smart ? llm.smartJudgeModel : llm.model;
  return { main, judge: judgeModel === llm.model ? main : wrap(judgeModel) };
}
