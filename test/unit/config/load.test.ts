import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../../src/core/errors.js';
import { inScope } from '../../../src/core/url.js';
import { ConfigSchema } from '../../../src/config/schema.js';
import {
  deepMerge,
  flagsToConfig,
  loadConfig,
  summariseConfig,
  type LoadOptions,
} from '../../../src/config/load.js';

const FIX = path.resolve(import.meta.dirname, '../../fixtures/config');
const EMPTY_DIR = path.resolve(import.meta.dirname); // contains no explorer.config.ts
const URL_ = 'http://localhost:3000';

function load(opts: LoadOptions = {}) {
  return loadConfig({ url: URL_, cwd: EMPTY_DIR, env: {}, ...opts });
}

async function configError(p: Promise<unknown>): Promise<ConfigError> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ConfigError);
  return err as ConfigError;
}

describe('loadConfig: defaults', () => {
  it('applies every default from section 7', async () => {
    const cfg = await load();
    expect(cfg.baseURL).toBe(URL_);
    expect(cfg.scope).toMatchObject({
      include: ['^/'],
      exclude: ['^/admin', 'logout'],
      maxDepth: 3,
      maxPages: 50,
      maxPerPattern: 5,
      maxRunMinutes: 10,
    });
    expect(cfg.auth.storageState).toBeUndefined();
    expect(cfg.safety.denylist).toEqual([
      'delete',
      'remove',
      'log ?out',
      'sign ?out',
      'pay now',
      'cancel',
      'unsubscribe',
    ]);
    expect(cfg.checks).toEqual({
      slowPageMs: 3000,
      axeTags: ['wcag2a', 'wcag2aa', 'wcag21aa'],
      ignoreConsole: ['favicon.ico'],
    });
    expect(cfg.llm).toMatchObject({
      provider: 'gemini',
      model: 'gemini-3.1-flash-lite',
      smartJudgeModel: 'gemini-3.6-flash',
      temperature: 0,
      maxLlmCalls: 150,
      maxAgentSteps: 15,
      maxFormSets: 7,
      cacheDir: '.explorer-cache',
      smart: false,
      cache: true,
      apiKeyEnv: 'GEMINI_API_KEY',
      maxRpm: 12,
    });
    expect(cfg.llm.baseURL).toBeUndefined();
    expect(cfg.forms).toEqual({ enabled: true, maxForms: 10 });
    expect(cfg.tests).toEqual({
      enabled: true,
      outDir: 'generated-tests/pending',
      flows: ['signup', 'login', 'search', 'add-to-cart', 'checkout'],
    });
    expect(cfg.report).toEqual({ outDir: path.join(EMPTY_DIR, 'report'), failOn: 'critical' });
    expect(cfg.configPath).toBeUndefined();
  });

  it('adds the URL host to allowedDomains when none are configured', async () => {
    const cfg = await load({ url: 'http://127.0.0.1:3100/start' });
    expect(cfg.scope.allowedDomains).toEqual(['127.0.0.1']);
  });

  it('compiles scope regexes so inScope can use the resolved scope directly', async () => {
    const cfg = await load();
    expect(inScope('http://localhost:3000/products', cfg.scope)).toBe(true);
    expect(inScope('http://localhost:3000/admin', cfg.scope)).toBe(false);
    expect(inScope('http://example.com/', cfg.scope)).toBe(false);
  });

  it('compiles the denylist case-insensitively', async () => {
    const cfg = await load();
    const denied = (s: string) => cfg.safety.denyRe.some((re) => re.test(s));
    expect(denied('Delete account')).toBe(true);
    expect(denied('Log Out')).toBe(true);
    expect(denied('Signout')).toBe(true);
    expect(denied('Add to cart')).toBe(false);
  });

  it('picks the default models of the chosen provider', async () => {
    const cfg = await load({ flags: { provider: 'openai' } });
    expect(cfg.llm.model).toBe('gpt-6.1-terra');
    expect(cfg.llm.smartJudgeModel).toBe('gpt-6.1-terra');
  });
});

describe('loadConfig: config file', () => {
  it('overrides defaults with file values and keeps the other defaults', async () => {
    const cfg = await load({ configPath: path.join(FIX, 'valid.config.ts'), url: undefined });
    expect(cfg.baseURL).toBe('http://localhost:4000');
    expect(cfg.scope.maxDepth).toBe(4);
    expect(cfg.scope.maxPages).toBe(20);
    expect(cfg.scope.exclude).toEqual(['^/private']); // arrays replace, never concatenate
    expect(cfg.scope.maxPerPattern).toBe(5);
    expect(cfg.llm.maxLlmCalls).toBe(50);
    expect(cfg.forms.enabled).toBe(false);
    expect(cfg.report.failOn).toBe('major');
    expect(cfg.configPath).toBe(path.join(FIX, 'valid.config.ts'));
  });

  it('resolves report.outDir against cwd', async () => {
    const cfg = await load({ configPath: path.join(FIX, 'valid.config.ts'), cwd: '/tmp/x' });
    expect(cfg.report.outDir).toBe(path.resolve('/tmp/x', 'out/report'));
  });

  it('finds ./explorer.config.ts in cwd when no path is given', async () => {
    const cfg = await load({ cwd: path.join(FIX, 'default-dir') });
    expect(cfg.scope.maxPages).toBe(7);
    expect(cfg.configPath).toBe(path.join(FIX, 'default-dir', 'explorer.config.ts'));
  });

  it('loads the repo example config for bug-zoo', async () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../..');
    const cfg = await loadConfig({ cwd: repoRoot, env: {} });
    expect(cfg.baseURL).toBe('http://localhost:3000');
    expect(cfg.scope.allowedDomains).toEqual(['localhost']);
  });

  it('keeps a file model when the provider is unchanged', async () => {
    const cfg = await load({ configPath: path.join(FIX, 'openai.config.mjs') });
    expect(cfg.llm.model).toBe('gpt-6-luna');
  });

  it('drops the file model when the CLI switches provider', async () => {
    const cfg = await load({
      configPath: path.join(FIX, 'openai.config.mjs'),
      flags: { provider: 'gemini' },
    });
    expect(cfg.llm.model).toBe('gemini-3.1-flash-lite');
  });

  it('rejects a missing config file', async () => {
    const err = await configError(load({ configPath: 'nope.config.ts' }));
    expect(err.message).toContain('Config file not found: nope.config.ts');
  });

  it('rejects a file that does not export an object', async () => {
    const err = await configError(load({ configPath: path.join(FIX, 'not-object.config.mjs') }));
    expect(err.message).toContain('must default-export an object');
  });
});

describe('loadConfig: CLI flags and URL', () => {
  it('lets flags override the file', async () => {
    const cfg = await load({
      configPath: path.join(FIX, 'valid.config.ts'),
      flags: {
        depth: 2,
        maxPages: 5,
        maxMinutes: 1.5,
        failOn: 'none',
        out: 'r2',
        storageState: '.auth/state.json',
      },
    });
    expect(cfg.scope.maxDepth).toBe(2);
    expect(cfg.scope.maxPages).toBe(5);
    expect(cfg.scope.maxRunMinutes).toBe(1.5);
    expect(cfg.report.failOn).toBe('none');
    expect(cfg.report.outDir).toBe(path.join(EMPTY_DIR, 'r2'));
    expect(cfg.auth.storageState).toBe('.auth/state.json');
    expect(cfg.llm.maxLlmCalls).toBe(50); // untouched file value survives
  });

  it('lets the positional URL override the file baseURL', async () => {
    const cfg = await load({ configPath: path.join(FIX, 'valid.config.ts'), url: URL_ });
    expect(cfg.baseURL).toBe(URL_);
  });

  it('maps --no-forms, --no-tests, --no-cache and --smart', async () => {
    const cfg = await load({ flags: { forms: false, tests: false, cache: false, smart: true } });
    expect(cfg.forms.enabled).toBe(false);
    expect(cfg.tests.enabled).toBe(false);
    expect(cfg.llm.cache).toBe(false);
    expect(cfg.llm.smart).toBe(true);
  });

  it('carries --i-have-permission as the runtime flag safety.iHavePermission', async () => {
    expect((await load({})).safety.iHavePermission).toBe(false);
    expect((await load({ flags: { iHavePermission: true } })).safety.iHavePermission).toBe(true);
  });

  it('does not re-enable forms that the file disabled when --no-forms is absent', async () => {
    const cfg = await load({
      configPath: path.join(FIX, 'valid.config.ts'),
      flags: { forms: true },
    });
    expect(cfg.forms.enabled).toBe(false);
  });

  it('requires a baseURL from somewhere', async () => {
    const err = await configError(load({ url: undefined }));
    expect(err.issues[0]).toMatch(/^baseURL: Required/);
  });
});

describe('loadConfig: validation', () => {
  it('rejects a wrong type with a readable path', async () => {
    const err = await configError(load({ configPath: path.join(FIX, 'wrong-type.config.mjs') }));
    expect(err.issues).toEqual([
      'llm.maxLlmCalls: Invalid input: expected number, received string',
    ]);
    expect(err.message).toContain('llm.maxLlmCalls');
  });

  it('rejects a bad regex', async () => {
    const err = await configError(load({ configPath: path.join(FIX, 'bad-regex.config.mjs') }));
    expect(err.issues).toHaveLength(1);
    expect(err.issues[0]).toMatch(/^scope\.include\.0: .*Unterminated group/);
  });

  it('rejects a bad denylist regex', async () => {
    const err = await configError(load({ configPath: path.join(FIX, 'bad-denylist.config.mjs') }));
    expect(err.issues).toHaveLength(1);
    expect(err.issues[0]).toMatch(/^safety\.denylist\.1: .*Nothing to repeat/);
  });

  it('rejects an unknown failOn value', async () => {
    const err = await configError(load({ flags: { failOn: 'oops' } }));
    expect(err.issues[0]).toMatch(/^report\.failOn: /);
  });

  it('rejects an unknown provider', async () => {
    const err = await configError(load({ flags: { provider: 'claude' } }));
    expect(err.issues[0]).toMatch(/^llm\.provider: /);
  });

  it('rejects unknown keys so typos are caught', async () => {
    const err = await configError(load({ configPath: path.join(FIX, 'typo.config.mjs') }));
    expect(err.issues).toEqual(['scope: Unrecognized key: "maxDepht"']);
  });

  it('rejects out-of-range numbers', async () => {
    const err = await configError(load({ flags: { depth: -1, maxPages: 0 } }));
    expect(err.issues.map((i) => i.split(':')[0])).toEqual(['scope.maxDepth', 'scope.maxPages']);
  });

  it('rejects a non-http URL', async () => {
    const err = await configError(load({ url: 'ftp://localhost/' }));
    expect(err.issues).toEqual(['baseURL: Expected an http(s) URL']);
  });
});

describe('API key handling', () => {
  const SECRET = 'fake-gemini-secret-value';

  it('reports key presence for the selected provider only', async () => {
    expect((await load({ env: { GEMINI_API_KEY: SECRET } })).apiKeyPresent).toBe(true);
    expect((await load({ env: { OPENAI_API_KEY: SECRET } })).apiKeyPresent).toBe(false);
    expect((await load({ env: { GEMINI_API_KEY: '  ' } })).apiKeyPresent).toBe(false);
    const openai = await load({
      env: { OPENAI_API_KEY: 'fake-openai-key' },
      flags: { provider: 'openai' },
    });
    expect(openai.apiKeyPresent).toBe(true);
  });

  it('reads the key from llm.apiKeyEnv, so the openai adapter can use the Gemini endpoint', async () => {
    const cfg = await load({
      configPath: path.join(FIX, 'openai-compat.config.mjs'),
      env: { GEMINI_API_KEY: SECRET },
    });
    expect(cfg.apiKeyPresent).toBe(true);
    expect(cfg.llm).toMatchObject({
      provider: 'openai',
      model: 'gemini-3.1-flash-lite',
      baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
      apiKeyEnv: 'GEMINI_API_KEY',
      maxRpm: 12,
    });
    expect(summariseConfig(cfg, EMPTY_DIR)).toMatchObject({
      llm: { baseURL: cfg.llm.baseURL, apiKeyEnv: 'GEMINI_API_KEY', apiKey: '[redacted]' },
    });
  });

  it('has no rate limit by default for openai', async () => {
    const cfg = await load({ flags: { provider: 'openai' } });
    expect(cfg.llm).toMatchObject({ apiKeyEnv: 'OPENAI_API_KEY', maxRpm: 0 });
  });

  it.each([
    [{ baseURL: 'ftp://x' }, 'llm.baseURL'],
    [{ apiKeyEnv: 'gemini key' }, 'llm.apiKeyEnv'],
    [{ maxRpm: -1 }, 'llm.maxRpm'],
    [{ maxRpm: 1.5 }, 'llm.maxRpm'],
  ])('rejects llm %j', (llm, where) => {
    const r = ConfigSchema.safeParse({ llm });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path.join('.'))).toContain(where);
  });

  it('never puts the key in the resolved config or the summary', async () => {
    const cfg = await load({ env: { GEMINI_API_KEY: SECRET } });
    expect(JSON.stringify(cfg)).not.toContain(SECRET);
    const summary = summariseConfig(cfg, EMPTY_DIR);
    expect(JSON.stringify(summary)).not.toContain(SECRET);
    expect(summary).toMatchObject({ llm: { apiKey: '[redacted]' } });
  });

  it('summary is JSON-safe and uses relative paths', async () => {
    const cfg = await load({ configPath: path.join(FIX, 'valid.config.ts') });
    const summary = summariseConfig(cfg, EMPTY_DIR);
    expect(JSON.parse(JSON.stringify(summary))).toEqual(summary);
    expect(summary).toMatchObject({
      report: { outDir: 'out/report' },
      configFile: '../../fixtures/config/valid.config.ts',
      llm: { apiKey: 'missing' },
    });
  });
});

describe('flagsToConfig', () => {
  it('produces nothing for no flags', () => {
    expect(flagsToConfig({})).toEqual({});
  });

  it('maps each flag onto its config key', () => {
    expect(
      flagsToConfig({
        depth: 2,
        maxPages: 9,
        maxMinutes: 3,
        provider: 'openai',
        model: 'm',
        storageState: 's.json',
        out: 'o',
        failOn: 'major',
        forms: false,
        tests: false,
      }),
    ).toEqual({
      scope: { maxDepth: 2, maxPages: 9, maxRunMinutes: 3 },
      llm: { provider: 'openai', model: 'm' },
      auth: { storageState: 's.json' },
      report: { outDir: 'o', failOn: 'major' },
      forms: { enabled: false },
      tests: { enabled: false },
    });
  });
});

describe('deepMerge', () => {
  it('merges nested objects, replaces arrays and skips undefined', () => {
    expect(
      deepMerge({ a: { x: 1, y: [1, 2] }, b: 1 }, { a: { y: [3], z: 2 }, b: undefined }),
    ).toEqual({ a: { x: 1, y: [3], z: 2 }, b: 1 });
  });

  it('drops undefined leaves even where the base has no object', () => {
    expect(deepMerge({}, { a: { x: undefined, y: 1 } })).toEqual({ a: { y: 1 } });
  });

  it('does not mutate its inputs', () => {
    const base = { a: { x: 1 } };
    deepMerge(base, { a: { x: 2 } });
    expect(base).toEqual({ a: { x: 1 } });
  });
});
