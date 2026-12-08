import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ConfigError } from '../core/errors.js';
import {
  API_KEY_ENV,
  DEFAULT_MAX_RPM,
  ConfigSchema,
  DEFAULT_MODELS,
  type ExplorerConfig,
  type ProviderName,
} from './schema.js';

export const DEFAULT_CONFIG_FILE = 'explorer.config.ts';

/** CLI options after commander parsing. `forms`/`tests`/`cache` are false only for `--no-*`. */
export interface CliFlags {
  depth?: number;
  maxPages?: number;
  maxMinutes?: number;
  provider?: string;
  model?: string;
  smart?: boolean;
  forms?: boolean;
  tests?: boolean;
  cache?: boolean;
  storageState?: string;
  out?: string;
  failOn?: string;
  iHavePermission?: boolean;
}

/** A validated config with defaults, CLI overrides and derived fields applied. */
export interface ResolvedConfig extends Omit<
  ExplorerConfig,
  'baseURL' | 'scope' | 'safety' | 'llm' | 'report'
> {
  baseURL: string;
  scope: ExplorerConfig['scope'] & { includeRe: RegExp[]; excludeRe: RegExp[] };
  safety: ExplorerConfig['safety'] & {
    denyRe: RegExp[];
    /** `--i-have-permission`: also lets the link check request other (non-local) hosts. */
    iHavePermission: boolean;
  };
  llm: ExplorerConfig['llm'] & {
    model: string;
    smartJudgeModel: string;
    /** `--smart`: use smartJudgeModel for the judge step. */
    smart: boolean;
    /** False with `--no-cache`: skip cache reads (writes still happen). */
    cache: boolean;
    /** The env var the key is read from. */
    apiKeyEnv: string;
    maxRpm: number;
  };
  report: ExplorerConfig['report'] & { outDir: string /* absolute */ };
  /** Whether the selected provider's key is set. Never the key itself. */
  apiKeyPresent: boolean;
  /** Absolute path of the config file that was loaded, if any. */
  configPath?: string;
}

export interface LoadOptions {
  /** Positional `<url>`; highest precedence. */
  url?: string;
  /** `--config`. When omitted, `./explorer.config.ts` is used if it exists. */
  configPath?: string;
  flags?: CliFlags;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

type Raw = Record<string, unknown>;

function isPlainObject(v: unknown): v is Raw {
  return typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype;
}

/** Recursively merge plain objects; arrays and scalars in `over` replace, `undefined` is skipped. */
export function deepMerge(base: Raw, over: Raw): Raw {
  const out: Raw = { ...base };
  for (const [key, value] of Object.entries(over)) {
    if (value === undefined) continue;
    const prev = out[key];
    if (isPlainObject(value)) {
      out[key] = deepMerge(isPlainObject(prev) ? prev : {}, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** Map CLI flags onto the config keys they override (section 7). Unset flags produce nothing. */
export function flagsToConfig(flags: CliFlags): Raw {
  const raw: Raw = {
    scope: { maxDepth: flags.depth, maxPages: flags.maxPages, maxRunMinutes: flags.maxMinutes },
    llm: { provider: flags.provider, model: flags.model },
    auth: { storageState: flags.storageState },
    report: { outDir: flags.out, failOn: flags.failOn },
  };
  if (flags.forms === false) raw.forms = { enabled: false };
  if (flags.tests === false) raw.tests = { enabled: false };
  // deepMerge into {} drops the undefined leaves and any section left empty.
  return pruneEmpty(deepMerge({}, raw));
}

function pruneEmpty(o: Raw): Raw {
  const out: Raw = {};
  for (const [k, v] of Object.entries(o)) {
    if (isPlainObject(v)) {
      const inner = pruneEmpty(v);
      if (Object.keys(inner).length > 0) out[k] = inner;
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** Format zod issues as `path: message`, the form the CLI prints before exiting 2. */
export function formatIssues(issues: { path: PropertyKey[]; message: string }[]): string[] {
  return issues.map(
    (i) => `${i.path.length ? i.path.map(String).join('.') : '(root)'}: ${i.message}`,
  );
}

async function importConfigFile(file: string): Promise<Raw> {
  let mod: { default?: unknown };
  try {
    // Works for .js/.mjs everywhere, and for .ts under tsx, vitest or Node ≥ 22.18 type stripping.
    mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
  } catch (err) {
    throw new ConfigError(`Could not load config file ${file}: ${(err as Error).message}`, [], {
      cause: err,
    });
  }
  if (!isPlainObject(mod.default)) {
    throw new ConfigError(`Config file ${file} must default-export an object (use defineConfig).`);
  }
  return mod.default;
}

function findConfigFile(cwd: string, configPath?: string): string | undefined {
  if (configPath !== undefined) {
    const abs = path.resolve(cwd, configPath);
    if (!existsSync(abs)) throw new ConfigError(`Config file not found: ${configPath}`);
    return abs;
  }
  const fallback = path.join(cwd, DEFAULT_CONFIG_FILE);
  return existsSync(fallback) ? fallback : undefined;
}

function compile(sources: string[], flags = ''): RegExp[] {
  return sources.map((s) => new RegExp(s, flags));
}

/**
 * Load the config: schema defaults → config file → CLI flags → positional URL.
 * Throws `ConfigError` with one `path: message` line per problem.
 */
export async function loadConfig(opts: LoadOptions = {}): Promise<ResolvedConfig> {
  const cwd = opts.cwd ?? process.cwd();
  const env = opts.env ?? process.env;
  const flags = opts.flags ?? {};

  const configPath = findConfigFile(cwd, opts.configPath);
  let fileRaw = configPath ? await importConfigFile(configPath) : {};

  // A model chosen for the file's provider is wrong for a different provider picked on the CLI.
  const fileLlm = isPlainObject(fileRaw.llm) ? fileRaw.llm : {};
  if (flags.provider !== undefined && flags.model === undefined) {
    if ((fileLlm.provider ?? 'gemini') !== flags.provider) {
      fileRaw = { ...fileRaw, llm: { ...fileLlm, model: undefined, smartJudgeModel: undefined } };
    }
  }

  const merged = deepMerge(fileRaw, flagsToConfig(flags));
  if (opts.url !== undefined) merged.baseURL = opts.url;

  const parsed = ConfigSchema.safeParse(merged);
  if (!parsed.success) {
    const issues = formatIssues(parsed.error.issues);
    throw new ConfigError(`Invalid configuration:\n  ${issues.join('\n  ')}`, issues);
  }
  const cfg = parsed.data;

  if (cfg.baseURL === undefined) {
    const msg = 'baseURL: Required. Pass a URL (explorer <url>) or set baseURL in the config file.';
    throw new ConfigError(msg, [msg]);
  }

  const provider: ProviderName = cfg.llm.provider;
  const apiKeyEnv = cfg.llm.apiKeyEnv ?? API_KEY_ENV[provider];
  const allowedDomains =
    cfg.scope.allowedDomains.length > 0
      ? cfg.scope.allowedDomains
      : [new URL(cfg.baseURL).hostname];

  return {
    ...cfg,
    baseURL: cfg.baseURL,
    scope: {
      ...cfg.scope,
      allowedDomains,
      includeRe: compile(cfg.scope.include),
      excludeRe: compile(cfg.scope.exclude),
    },
    safety: {
      ...cfg.safety,
      denyRe: compile(cfg.safety.denylist, 'i'),
      iHavePermission: flags.iHavePermission ?? false,
    },
    llm: {
      ...cfg.llm,
      model: cfg.llm.model ?? DEFAULT_MODELS[provider].model,
      smartJudgeModel: cfg.llm.smartJudgeModel ?? DEFAULT_MODELS[provider].smartJudgeModel,
      smart: flags.smart ?? false,
      cache: flags.cache ?? true,
      apiKeyEnv,
      maxRpm: cfg.llm.maxRpm ?? DEFAULT_MAX_RPM[provider],
    },
    report: { ...cfg.report, outDir: path.resolve(cwd, cfg.report.outDir) },
    apiKeyPresent: Boolean(env[apiKeyEnv]?.trim()),
    ...(configPath !== undefined && { configPath }),
  };
}

/**
 * Secrets-free, JSON-safe view of the config for `RunResult.configSummary` and the CLI printout.
 * Paths are made relative to `cwd` so no home directory leaks into a published report.
 */
export function summariseConfig(cfg: ResolvedConfig, cwd = process.cwd()): Record<string, unknown> {
  const rel = (p: string): string => path.relative(cwd, p).split(path.sep).join('/') || '.';
  const { scope, llm, report } = cfg;
  return {
    baseURL: cfg.baseURL,
    configFile: cfg.configPath !== undefined ? rel(cfg.configPath) : null,
    scope: {
      allowedDomains: scope.allowedDomains,
      include: scope.include,
      exclude: scope.exclude,
      maxDepth: scope.maxDepth,
      maxPages: scope.maxPages,
      maxPerPattern: scope.maxPerPattern,
      maxRunMinutes: scope.maxRunMinutes,
    },
    auth: { storageState: cfg.auth.storageState ?? null },
    safety: { denylist: cfg.safety.denylist },
    checks: cfg.checks,
    llm: {
      provider: llm.provider,
      model: llm.model,
      smartJudgeModel: llm.smartJudgeModel,
      smart: llm.smart,
      cache: llm.cache,
      temperature: llm.temperature,
      maxLlmCalls: llm.maxLlmCalls,
      maxAgentSteps: llm.maxAgentSteps,
      maxFormSets: llm.maxFormSets,
      cacheDir: llm.cacheDir,
      ...(llm.baseURL !== undefined && { baseURL: llm.baseURL }),
      apiKeyEnv: llm.apiKeyEnv,
      maxRpm: llm.maxRpm,
      apiKey: cfg.apiKeyPresent ? '[redacted]' : 'missing',
    },
    forms: cfg.forms,
    tests: cfg.tests,
    report: { outDir: rel(report.outDir), failOn: report.failOn },
  };
}
