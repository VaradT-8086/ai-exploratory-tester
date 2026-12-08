#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { Command, CommanderError, InvalidArgumentError, Option } from 'commander';
import dotenv from 'dotenv';
import {
  loadConfig as realLoadConfig,
  summariseConfig,
  type CliFlags,
  type ResolvedConfig,
} from './config/load.js';
import { API_KEY_ENV, FAIL_ON, PROVIDERS } from './config/schema.js';
import { ConfigError } from './core/errors.js';
import { createLogger, type Logger } from './core/logger.js';
import { buildReport } from './report/build.js';

/** Exit codes from WORKFLOW.md section 7. */
export const EXIT = { OK: 0, ISSUES: 1, USAGE: 2, FATAL: 3 } as const;

// Moved to core so the crawler can use it (robots.txt is skipped for local targets).
import { isLocalTarget } from './core/url.js';
import { displayPath, run } from './run.js';
export { isLocalTarget };

/** Map a thrown error to an exit code: config/usage errors are 2, anything else is fatal (3). */
export function exitCodeFor(err: unknown): number {
  if (err instanceof CommanderError) return err.exitCode === 0 ? EXIT.OK : EXIT.USAGE;
  if (err instanceof ConfigError) return EXIT.USAGE;
  return EXIT.FATAL;
}

/** Options as commander parses them (camelCased long flags). */
export interface CliOptions extends CliFlags {
  config?: string;
  iHavePermission?: boolean;
  verbose?: boolean;
}

/** Everything `main` touches outside its arguments, so tests can stub it. */
export interface CliDeps {
  loadEnv: () => void;
  loadConfig: typeof realLoadConfig;
  /** The pipeline; defaults to `run()` from run.ts. */
  run?: (cfg: ResolvedConfig, log: Logger) => Promise<number>;
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  env: NodeJS.ProcessEnv;
  cwd: string;
  color: boolean;
}

function defaultDeps(): CliDeps {
  return {
    loadEnv: () => void dotenv.config({ quiet: true }),
    loadConfig: realLoadConfig,
    stdout: (s) => void process.stdout.write(s),
    stderr: (s) => void process.stderr.write(s),
    env: process.env,
    cwd: process.cwd(),
    color: Boolean(process.stderr.isTTY) && !process.env.NO_COLOR,
  };
}

/** The secrets-free resolved config as readable text (shown with --verbose). */
export function configText(cfg: ResolvedConfig, cwd: string): string {
  return inspect(summariseConfig(cfg, cwd), { depth: null, colors: false, breakLength: 100 });
}

function numberArg(value: string): number {
  const n = Number(value);
  if (value.trim() === '' || !Number.isFinite(n))
    throw new InvalidArgumentError('Expected a number.');
  return n;
}

/** Pick the config-overriding flags out of commander's options. */
export function toFlags(opts: CliOptions): CliFlags {
  return {
    depth: opts.depth,
    maxPages: opts.maxPages,
    maxMinutes: opts.maxMinutes,
    provider: opts.provider,
    model: opts.model,
    smart: opts.smart,
    forms: opts.forms,
    tests: opts.tests,
    cache: opts.cache,
    storageState: opts.storageState,
    out: opts.out,
    failOn: opts.failOn,
    iHavePermission: opts.iHavePermission,
  };
}

function packageVersion(): string {
  // ../package.json from both src/cli.ts and dist/cli.js.
  const pkgUrl = new URL('../package.json', import.meta.url);
  return (JSON.parse(readFileSync(pkgUrl, 'utf8')) as { version: string }).version;
}

/** Parse `argv` (user args only), run the command and return the process exit code. */
export async function main(argv: string[], overrides: Partial<CliDeps> = {}): Promise<number> {
  const deps: CliDeps = { ...defaultDeps(), ...overrides };
  let exitCode: number = EXIT.OK;
  const verbose = argv.includes('--verbose');
  const log = createLogger({ verbose, color: deps.color, write: (l) => deps.stderr(`${l}\n`) });

  // Keys must be in the environment before the config reports apiKeyPresent.
  deps.loadEnv();

  const program = new Command('explorer')
    .description('Explore a web app, check every page, probe forms with an LLM and write a report.')
    .version(packageVersion())
    .argument('<url>', 'target URL (localhost only unless --i-have-permission)')
    .option('-c, --config <path>', 'config file (default: ./explorer.config.ts if present)')
    .option('--depth <n>', 'scope.maxDepth', numberArg)
    .option('--max-pages <n>', 'scope.maxPages', numberArg)
    .option('--max-minutes <n>', 'scope.maxRunMinutes', numberArg)
    .addOption(new Option('--provider <name>', 'llm.provider').choices(PROVIDERS))
    .option('--model <id>', 'llm.model')
    .option('--smart', 'use llm.smartJudgeModel for the judge step')
    .option('--no-forms', 'skip LLM form probing (zero LLM calls)')
    .option('--no-tests', 'skip test generation')
    .option('--no-cache', 'bypass LLM cache reads')
    .option('--storage-state <path>', 'auth.storageState')
    .option('--out <dir>', 'report.outDir')
    .addOption(
      new Option('--fail-on <severity>', 'exit 1 if issues at/above severity').choices(FAIL_ON),
    )
    .option('--i-have-permission', 'allow non-localhost targets')
    .option('--verbose', 'debug logging and stack traces')
    .exitOverride()
    .configureOutput({ writeOut: deps.stdout, writeErr: deps.stderr })
    .action(async (url: string, opts: CliOptions) => {
      let target: URL;
      try {
        target = new URL(url);
      } catch {
        throw new ConfigError(`Invalid URL: ${url}`);
      }
      if (!isLocalTarget(target.href) && !opts.iHavePermission) {
        throw new ConfigError(
          `Refusing to explore ${target.host}: only localhost, 127.0.0.1 and ::1 are allowed by ` +
            'default. Pass --i-have-permission if you are authorised to test this site.',
        );
      }

      let cfg = await deps.loadConfig({
        url,
        configPath: opts.config,
        flags: toFlags(opts),
        cwd: deps.cwd,
        env: deps.env,
      });

      // Missing key: degrade to --no-forms instead of failing, so fork PRs and demos still run.
      if (cfg.forms.enabled && !cfg.apiKeyPresent) {
        log.warn(
          `${API_KEY_ENV[cfg.llm.provider]} is not set; continuing without form probing (--no-forms).`,
        );
        cfg = { ...cfg, forms: { ...cfg.forms, enabled: false } };
      }

      log.debug(`resolved config:\n${configText(cfg, deps.cwd)}`);
      const pipeline = deps.run ?? ((c, l) => run(c, l, { stdout: deps.stdout, cwd: deps.cwd }));
      exitCode = await pipeline(cfg, log);
    });

  program
    .command('report')
    .description('rebuild report/index.html from a results.json')
    .argument('<results.json>', 'path to results.json')
    .action(async (file: string) => {
      const resultsPath = path.resolve(deps.cwd, file);
      const html = await buildReport(resultsPath, path.dirname(resultsPath), { cwd: deps.cwd });
      deps.stdout(`${displayPath(html, deps.cwd)}\n`);
    });

  try {
    await program.parseAsync(argv, { from: 'user' });
    return exitCode;
  } catch (err) {
    const code = exitCodeFor(err);
    // Commander has already printed its own usage message.
    if (!(err instanceof CommanderError)) {
      log.error(err instanceof Error ? err.message : String(err));
      if (code === EXIT.FATAL && verbose && err instanceof Error && err.stack) {
        log.error(err.stack);
      }
    }
    return code;
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
