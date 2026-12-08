import { z } from 'zod';

export const FLOW_KINDS = ['signup', 'login', 'search', 'add-to-cart', 'checkout'] as const;
export const PROVIDERS = ['gemini', 'openai'] as const;
export const FAIL_ON = ['critical', 'major', 'minor', 'none'] as const;

export type ProviderName = (typeof PROVIDERS)[number];

/** Default model IDs per provider, applied when the config leaves `llm.model` unset. */
export const DEFAULT_MODELS: Record<ProviderName, { model: string; smartJudgeModel: string }> = {
  gemini: { model: 'gemini-3.1-flash-lite', smartJudgeModel: 'gemini-3.5-flash' },
  openai: { model: 'gpt-6.1-terra', smartJudgeModel: 'gpt-6.1-terra' },
};

/** Env var holding each provider's API key. Keys are only ever read from the environment. */
export const API_KEY_ENV: Record<ProviderName, string> = {
  gemini: 'GEMINI_API_KEY',
  openai: 'OPENAI_API_KEY',
};

// Fail at load time, with the engine's own message, rather than when the crawler first matches.
const regexString = z.string().superRefine((src, ctx) => {
  try {
    new RegExp(src);
  } catch (err) {
    ctx.addIssue({ code: 'custom', message: (err as Error).message });
  }
});

/** The full explorer configuration with the defaults from WORKFLOW.md section 7. */
export const ConfigSchema = z.strictObject({
  baseURL: z.url({ protocol: /^https?$/, error: 'Expected an http(s) URL' }).optional(),
  scope: z
    .strictObject({
      // Empty means "the host of baseURL"; the loader fills it in.
      allowedDomains: z.array(z.string().min(1)).default([]),
      include: z.array(regexString).default(['^/']),
      exclude: z.array(regexString).default(['^/admin', 'logout']),
      maxDepth: z.int().min(0).default(3),
      maxPages: z.int().positive().default(50),
      maxPerPattern: z.int().positive().default(5),
      maxRunMinutes: z.number().positive().default(10),
    })
    .prefault({}),
  auth: z.strictObject({ storageState: z.string().min(1).optional() }).prefault({}),
  safety: z
    .strictObject({
      denylist: z
        .array(regexString)
        .default(['delete', 'remove', 'log ?out', 'sign ?out', 'pay now', 'cancel', 'unsubscribe']),
    })
    .prefault({}),
  checks: z
    .strictObject({
      slowPageMs: z.int().positive().default(3000),
      axeTags: z.array(z.string().min(1)).default(['wcag2a', 'wcag2aa', 'wcag21aa']),
      ignoreConsole: z.array(z.string()).default(['favicon.ico']),
    })
    .prefault({}),
  llm: z
    .strictObject({
      provider: z.enum(PROVIDERS).default('gemini'),
      // Optional so that switching provider also switches the default model (DEFAULT_MODELS).
      model: z.string().min(1).optional(),
      smartJudgeModel: z.string().min(1).optional(),
      temperature: z.number().min(0).max(2).default(0),
      maxLlmCalls: z.int().min(0).default(150),
      maxAgentSteps: z.int().positive().default(15),
      maxFormSets: z.int().min(1).max(7).default(7),
      cacheDir: z.string().min(1).default('.explorer-cache'),
    })
    .prefault({}),
  forms: z
    .strictObject({
      enabled: z.boolean().default(true),
      maxForms: z.int().min(0).default(10),
    })
    .prefault({}),
  tests: z
    .strictObject({
      enabled: z.boolean().default(true),
      outDir: z.string().min(1).default('generated-tests/pending'),
      flows: z.array(z.enum(FLOW_KINDS)).default([...FLOW_KINDS]),
    })
    .prefault({}),
  report: z
    .strictObject({
      outDir: z.string().min(1).default('report'),
      failOn: z.enum(FAIL_ON).default('critical'),
    })
    .prefault({}),
});

/** What a config file may contain (everything optional). */
export type ConfigInput = z.input<typeof ConfigSchema>;
/** A parsed config with defaults applied. */
export type ExplorerConfig = z.output<typeof ConfigSchema>;
