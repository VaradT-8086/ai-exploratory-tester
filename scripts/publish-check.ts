// Publish guard for GitHub Pages and CI artifacts (Task 4.1). No LLM, no network.
//   npx tsx scripts/publish-check.ts <report dir> <site dir>   copy what Pages may show, then scan it
//   npx tsx scripts/publish-check.ts --keys-only <dir>         scan a folder (e.g. unzipped traces)
// Copy mode takes only index.html, results.json and assets/*.png into a new or empty <site dir>
// (traces are never copied: they hold absolute source paths). It then scans every copied file for
// API-key patterns, the exact values of the API-key env vars and absolute home/runner paths.
// --keys-only skips the path rules (traces legitimately contain the CI runner's paths).
// A hit prints the file and the rule's name, never the matched text, and exits 1.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Env vars whose values must never be published. */
export const SECRET_ENV = ['GEMINI_API_KEY', 'OPENAI_API_KEY'] as const;

const KEY_RULES: [string, RegExp][] = [
  ['Google API key pattern', /AIza[0-9A-Za-z_-]{35}/],
  ['OpenAI key pattern', /sk-[A-Za-z0-9_-]{20,}/],
];
const PATH_RULES: [string, RegExp][] = [
  ['absolute path /home/', /\/home\//],
  ['absolute path /Users/', /\/Users\//],
  ['absolute path /root/', /\/root\//],
  ['CI runner path', /\/runner\/work\b/],
  ['Windows user path', /[A-Za-z]:\\+Users\\+/],
  ['file:/// URL', /file:\/\/\//],
];

/** Names of the rules a text breaks. `secrets` are exact values (shorter than 8 chars: ignored). */
export function scanText(text: string, secrets: readonly string[], keysOnly = false): string[] {
  const hits: string[] = [];
  for (const [name, re] of keysOnly ? KEY_RULES : [...KEY_RULES, ...PATH_RULES])
    if (re.test(text)) hits.push(name);
  for (const s of secrets) if (s.length >= 8 && text.includes(s)) hits.push('an API-key env value');
  return hits;
}

/** The values of the secret env vars that are set. */
export function secretValues(env: NodeJS.ProcessEnv): string[] {
  return SECRET_ENV.map((k) => env[k] ?? '').filter((v) => v.length > 0);
}

const PNG = /^[A-Za-z0-9._-]+\.png$/;

/** Copy the publishable files of a report folder into `site`; returns their site-relative paths. */
export function copyPublishable(report: string, site: string): string[] {
  for (const f of ['index.html', 'results.json'])
    if (!existsSync(path.join(report, f))) throw new Error(`${f} is missing in the report folder`);
  if (existsSync(site) && readdirSync(site).length > 0)
    throw new Error('the site folder must be new or empty');
  mkdirSync(path.join(site, 'assets'), { recursive: true });
  const files = ['index.html', 'results.json'];
  const assets = path.join(report, 'assets');
  if (existsSync(assets))
    for (const f of readdirSync(assets).sort())
      if (PNG.test(f) && statSync(path.join(assets, f)).isFile()) files.push(`assets/${f}`);
  for (const f of files) copyFileSync(path.join(report, f), path.join(site, f));
  return files;
}

/** Every file under `dir`, relative to it, sorted. */
function walk(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full, base));
    else if (e.isFile()) out.push(path.relative(base, full));
  }
  return out;
}

/** `file: rule` lines for every rule a file under `dir` breaks. */
export function scanDir(dir: string, secrets: readonly string[], keysOnly = false): string[] {
  const hits: string[] = [];
  for (const f of walk(dir))
    for (const rule of scanText(readFileSync(path.join(dir, f), 'latin1'), secrets, keysOnly))
      hits.push(`${f}: ${rule}`);
  return hits;
}

export function main(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
  out: (s: string) => void = (s) => void process.stdout.write(s),
  err: (s: string) => void = (s) => void process.stderr.write(s),
): number {
  const secrets = secretValues(env);
  try {
    if (argv[0] === '--keys-only') {
      if (!argv[1]) throw new Error('usage: publish-check --keys-only <dir>');
      const hits = scanDir(argv[1], secrets, true);
      for (const h of hits) err(`publish-check: ${h}\n`);
      out(`publish-check: ${walk(argv[1]).length} files scanned for keys, ${hits.length} hits\n`);
      return hits.length ? 1 : 0;
    }
    const [report, site] = argv;
    if (!report || !site) throw new Error('usage: publish-check <report dir> <site dir>');
    const files = copyPublishable(report, site);
    const hits = scanDir(site, secrets);
    for (const h of hits) err(`publish-check: ${h}\n`);
    out(`publish-check: ${files.length} files copied (no traces), ${hits.length} hits\n`);
    return hits.length ? 1 : 0;
  } catch (e) {
    err(`publish-check: ${(e as Error).message}\n`);
    return 2;
  }
}

const isEntryPoint = () => {
  const entry = process.argv[1];
  return entry !== undefined && path.resolve(entry) === fileURLToPath(import.meta.url);
};
if (isEntryPoint()) process.exitCode = main(process.argv.slice(2));
