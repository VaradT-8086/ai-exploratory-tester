import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CommanderError } from 'commander';
import { describe, expect, it, vi } from 'vitest';
import { EXIT, exitCodeFor, isLocalTarget, main, type CliDeps } from '../../src/cli.js';
import { loadConfig, type ResolvedConfig } from '../../src/config/load.js';
import { ConfigError } from '../../src/core/errors.js';
import { fixtureResult } from '../fixtures/report/result.js';

const FIX = path.resolve(import.meta.dirname, '../fixtures/config');
const EMPTY_DIR = path.resolve(import.meta.dirname, 'core'); // no explorer.config.ts here

/** Run main() with captured output and a stubbed run() that records the config. */
async function cli(argv: string[], rest: Partial<CliDeps> = {}) {
  let out = '';
  let err = '';
  const seen: ResolvedConfig[] = [];
  const order: string[] = [];
  const run = vi.fn((cfg: ResolvedConfig) => {
    seen.push(cfg);
    return Promise.resolve(EXIT.OK);
  });
  const code = await main(argv, {
    loadEnv: () => void order.push('env'),
    loadConfig: (opts) => {
      order.push('config');
      return loadConfig(opts);
    },
    run,
    stdout: (s) => void (out += s),
    stderr: (s) => void (err += s),
    env: { GEMINI_API_KEY: 'fake-gemini-key', OPENAI_API_KEY: 'fake-openai-key' },
    cwd: EMPTY_DIR,
    color: false,
    ...rest,
  });
  return { code, out, err, run, cfg: seen[0], order };
}

describe('isLocalTarget', () => {
  it.each([
    ['http://localhost:3000/', true],
    ['http://LOCALHOST/', true],
    ['https://127.0.0.1:8443/a', true],
    ['http://[::1]:3000/', true],
    ['https://example.com/', false],
    ['http://localhost.example.com/', false],
    ['http://127.0.0.2/', false],
    ['http://0.0.0.0:3000/', false],
    ['not a url', false],
  ])('%s → %s', (url, expected) => {
    expect(isLocalTarget(url)).toBe(expected);
  });
});

describe('exitCodeFor', () => {
  it('maps errors to exit codes', () => {
    expect(exitCodeFor(new ConfigError('bad'))).toBe(EXIT.USAGE);
    expect(exitCodeFor(new CommanderError(1, 'commander.unknownOption', 'x'))).toBe(EXIT.USAGE);
    expect(exitCodeFor(new CommanderError(0, 'commander.helpDisplayed', 'x'))).toBe(EXIT.OK);
    expect(exitCodeFor(new Error('boom'))).toBe(EXIT.FATAL);
    expect(exitCodeFor('weird')).toBe(EXIT.FATAL);
  });
});

describe('main: default command', () => {
  it('logs the resolved config with the flag applied under --verbose, without secrets', async () => {
    const { code, err, run } = await cli(['http://localhost:3000', '--depth', '2', '--verbose']);
    expect(code).toBe(EXIT.OK);
    expect(run).toHaveBeenCalledOnce();
    expect(err).toContain('resolved config:');
    expect(err).toContain('maxDepth: 2');
    expect(err).toContain("baseURL: 'http://localhost:3000'");
    expect(err).toContain("apiKey: '[redacted]'");
    expect(err).not.toContain('fake-gemini-key');
  });

  it('does not log the config without --verbose', async () => {
    const { err } = await cli(['http://localhost:3000']);
    expect(err).not.toContain('resolved config:');
  });

  it('maps every flag onto its config key', async () => {
    const { code, cfg } = await cli([
      'http://localhost:3000',
      '-c',
      path.join(FIX, 'valid.config.ts'),
      '--depth',
      '1',
      '--max-pages',
      '9',
      '--max-minutes',
      '2.5',
      '--provider',
      'openai',
      '--model',
      'gpt-6-luna',
      '--smart',
      '--no-forms',
      '--no-tests',
      '--no-cache',
      '--storage-state',
      '.auth/state.json',
      '--out',
      'out',
      '--fail-on',
      'minor',
      '--verbose',
    ]);
    expect(code).toBe(EXIT.OK);
    expect(cfg?.configPath).toBe(path.join(FIX, 'valid.config.ts'));
    expect(cfg?.baseURL).toBe('http://localhost:3000');
    expect(cfg?.scope).toMatchObject({ maxDepth: 1, maxPages: 9, maxRunMinutes: 2.5 });
    expect(cfg?.llm).toMatchObject({
      provider: 'openai',
      model: 'gpt-6-luna',
      smart: true,
      cache: false,
    });
    expect(cfg?.forms.enabled).toBe(false);
    expect(cfg?.tests.enabled).toBe(false);
    expect(cfg?.auth.storageState).toBe('.auth/state.json');
    expect(cfg?.report).toEqual({ outDir: path.join(EMPTY_DIR, 'out'), failOn: 'minor' });
  });

  it('leaves config values alone when flags are absent', async () => {
    const { cfg } = await cli(['http://localhost:3000']);
    expect(cfg?.scope.maxDepth).toBe(3);
    expect(cfg?.forms.enabled).toBe(true);
    expect(cfg?.tests.enabled).toBe(true);
    expect(cfg?.llm.cache).toBe(true);
    expect(cfg?.llm.smart).toBe(false);
  });

  it('loads .env before the config', async () => {
    const { order } = await cli(['http://localhost:3000']);
    expect(order).toEqual(['env', 'config']);
  });

  it('returns the exit code from run()', async () => {
    const { code } = await cli(['http://localhost:3000'], {
      run: () => Promise.resolve(EXIT.ISSUES),
    });
    expect(code).toBe(EXIT.ISSUES);
  });
});

describe('main: safety gate (NF-4)', () => {
  it('refuses a non-localhost target with exit 2 and never runs', async () => {
    const { code, err, run } = await cli(['https://example.com']);
    expect(code).toBe(EXIT.USAGE);
    expect(run).not.toHaveBeenCalled();
    expect(err).toContain('Refusing to explore example.com');
    expect(err).toContain('--i-have-permission');
  });

  it('allows a non-localhost target with --i-have-permission', async () => {
    const { code, cfg } = await cli(['https://example.com', '--i-have-permission']);
    expect(code).toBe(EXIT.OK);
    expect(cfg?.scope.allowedDomains).toEqual(['example.com']);
    // The link check may then request other hosts too.
    expect(cfg?.safety.iHavePermission).toBe(true);
  });

  it('leaves safety.iHavePermission false without the flag', async () => {
    const { cfg } = await cli(['http://localhost:3000']);
    expect(cfg?.safety.iHavePermission).toBe(false);
  });

  it.each(['http://127.0.0.1:3000', 'http://[::1]:3000'])('allows %s', async (url) => {
    expect((await cli([url])).code).toBe(EXIT.OK);
  });
});

describe('main: usage and config errors → exit 2', () => {
  it.each([
    ['a missing URL', []],
    ['an unknown option', ['http://localhost:3000', '--bogus']],
    ['a non-numeric number flag', ['http://localhost:3000', '--depth', 'abc']],
    ['an unknown provider', ['http://localhost:3000', '--provider', 'claude']],
    ['an unknown fail-on level', ['http://localhost:3000', '--fail-on', 'all']],
    ['an invalid URL', ['not-a-url']],
  ])('%s', async (_name, argv) => {
    const { code, run, err } = await cli(argv);
    expect(code).toBe(EXIT.USAGE);
    expect(run).not.toHaveBeenCalled();
    expect(err).not.toBe('');
  });

  it('prints readable path: message lines for invalid values', async () => {
    const { code, err } = await cli([
      'http://localhost:3000',
      '--depth',
      '-1',
      '--max-pages',
      '1.5',
    ]);
    expect(code).toBe(EXIT.USAGE);
    expect(err).toContain('Invalid configuration:');
    expect(err).toMatch(/scope\.maxDepth: .*>=0/);
    expect(err).toMatch(/scope\.maxPages: .*expected int/);
  });

  it('reports a bad config file', async () => {
    const { code, err } = await cli([
      'http://localhost:3000',
      '-c',
      path.join(FIX, 'wrong-type.config.mjs'),
    ]);
    expect(code).toBe(EXIT.USAGE);
    expect(err).toContain('llm.maxLlmCalls: Invalid input: expected number, received string');
  });

  it('exits 0 for --help', async () => {
    const { code, out } = await cli(['--help']);
    expect(code).toBe(EXIT.OK);
    expect(out).toContain('--i-have-permission');
    expect(out).toContain('--no-forms');
  });
});

describe('main: exit code from the run', () => {
  it.each([0, 1, 130])('passes run() returning %i through', async (n) => {
    const { code } = await cli(['http://localhost:3000'], { run: () => Promise.resolve(n) });
    expect(code).toBe(n);
  });
});

describe('main: report command', () => {
  it('rebuilds index.html next to results.json without running the pipeline', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cli-report-'));
    await writeFile(path.join(dir, 'results.json'), JSON.stringify(fixtureResult()));
    const loadCfg = vi.fn(loadConfig);
    const { code, out, run } = await cli(['report', 'results.json'], {
      cwd: dir,
      loadConfig: loadCfg,
    });
    expect(code).toBe(EXIT.OK);
    expect(run).not.toHaveBeenCalled();
    expect(loadCfg).not.toHaveBeenCalled();
    expect(out).toBe('index.html\n');
    expect(await readFile(path.join(dir, 'index.html'), 'utf8')).toContain('<!DOCTYPE html>');
  });

  it('exits 2 for a missing or invalid results.json', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cli-report-'));
    const missing = await cli(['report', 'nope.json'], { cwd: dir });
    expect(missing.code).toBe(EXIT.USAGE);
    expect(missing.err).toMatch(/Cannot read .*nope\.json \(ENOENT\)/);
    await writeFile(path.join(dir, 'bad.json'), '{"version": 1}');
    const bad = await cli(['report', 'bad.json'], { cwd: dir });
    expect(bad.code).toBe(EXIT.USAGE);
    expect(bad.err).toContain('bad.json: startedAt');
  });
});

describe('main: fatal errors → exit 3', () => {
  const boom = () => Promise.reject(new Error('kaboom'));

  it('prints the message without a stack by default', async () => {
    const { code, err } = await cli(['http://localhost:3000'], { run: boom });
    expect(code).toBe(EXIT.FATAL);
    expect(err).toContain('kaboom');
    expect(err).not.toMatch(/\n\s+at /);
  });

  it('prints the stack with --verbose', async () => {
    const { code, err } = await cli(['http://localhost:3000', '--verbose'], { run: boom });
    expect(code).toBe(EXIT.FATAL);
    expect(err).toMatch(/\n\s+at /);
  });
});

describe('main: missing API key', () => {
  it('warns and continues without forms', async () => {
    const { code, err, cfg } = await cli(['http://localhost:3000'], { env: {} });
    expect(code).toBe(EXIT.OK);
    expect(err).toContain('GEMINI_API_KEY is not set');
    expect(cfg?.forms.enabled).toBe(false);
  });

  it('checks the key of the selected provider', async () => {
    const { err, cfg } = await cli(['http://localhost:3000', '--provider', 'openai'], {
      env: { GEMINI_API_KEY: 'fake-gemini-key' },
    });
    expect(err).toContain('OPENAI_API_KEY is not set');
    expect(cfg?.forms.enabled).toBe(false);
  });

  it('stays quiet when forms are already disabled', async () => {
    const { err } = await cli(['http://localhost:3000', '--no-forms'], { env: {} });
    expect(err).toBe('');
  });
});
