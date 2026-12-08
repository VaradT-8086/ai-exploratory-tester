// CHECKPOINT M2 numbers, guarded in CI: the full run (crawl + checks + links + store) on bug-zoo
// finds ≥ 9/10 page bugs with ≤ 2 false positives, and BUGS=none gives ≤ 2 issues.
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseAnswerKey, scoreRun } from '../../scripts/score.js';
import { loadConfig } from '../../src/config/load.js';
import { createLogger } from '../../src/core/logger.js';
import type { RunResult } from '../../src/core/types.js';
import { run } from '../../src/run.js';
import { patternOf } from '../../src/core/url.js';
import { startZoo } from '../helpers/zoo.js';

const KEY = path.resolve(import.meta.dirname, '../../bug-zoo/bugs.json');
const RUN_TIMEOUT = 240_000;
// B05's delay is shortened for speed, so the slow-page threshold moves down with it. Both stay
// far above a normal local page load (tens of ms).
const SEARCH_DELAY_MS = '2000';
const SLOW_PAGE_MS = 1500;

/** Start bug-zoo, run the whole pipeline into a temp dir, return results.json and the dir. */
async function runZoo(bugs: 'all' | 'none') {
  const zoo = await startZoo({ BUGS: bugs, ZOO_SEARCH_DELAY_MS: SEARCH_DELAY_MS });
  try {
    const cwd = await mkdtemp(path.join(tmpdir(), `explorer-checks-${bugs}-`));
    const configPath = path.join(cwd, 'explorer.config.mjs');
    await writeFile(configPath, `export default { checks: { slowPageMs: ${SLOW_PAGE_MS} } };\n`);
    // Forms on: until probing lands (3.5–3.9) this only detects and queues forms (read-only).
    const cfg = await loadConfig({ url: zoo.url, cwd, configPath });
    const code = await run(cfg, createLogger({ write: () => undefined }), {
      stdout: () => undefined,
      cwd,
    });
    const results = JSON.parse(
      await readFile(path.join(cfg.report.outDir, 'results.json'), 'utf8'),
    ) as RunResult;
    const stats = (await (await fetch(`${zoo.url}/__zoo/stats`)).json()) as {
      deleteAccountClicks: number;
    };
    return { code, results, outDir: cfg.report.outDir, stats };
  } finally {
    await zoo.stop();
  }
}

describe('checks on bug-zoo', () => {
  it(
    'BUGS=all: ≥ 9/10 page bugs, ≤ 2 false positives, evidence only for pages with issues',
    async () => {
      const { code, results, outDir, stats } = await runZoo('all');
      const key = parseAnswerKey(JSON.parse(await readFile(KEY, 'utf8')));
      const score = scoreRun(results, key);
      const missed = score.bugs.filter((b) => b.bug.phase === 2 && !b.found).map((b) => b.bug.id);
      const fps = score.falsePositives.map((i) => `${i.type}: ${i.title}`);

      expect(code).toBe(1); // criticals at the default failOn
      expect(stats.deleteAccountClicks).toBe(0);
      expect(score.byPhase[2]?.found, `missed: ${missed.join(', ')}`).toBeGreaterThanOrEqual(9);
      expect(fps.length, fps.join('\n')).toBeLessThanOrEqual(2);

      // Task 3.3: the six bug-zoo forms, in probing priority order, product pages deduped.
      expect(results.forms.map((f) => patternOf(f.url))).toEqual([
        '/signup',
        '/checkout',
        '/login',
        '/products/:id',
        '/contact',
        '/search',
      ]);
      const contact = results.forms.find((f) => f.url.endsWith('/contact'));
      // B07 strips the contact labels: the name attribute stands in.
      expect(contact?.fields.map((f) => f.label)).toEqual(['name', 'email', 'message']);

      // CHK-6: a screenshot and a trace for each page with issues, nothing for the others.
      const withIssues = results.pages.filter((p) => p.issueIds.length > 0);
      const files = (await readdir(path.join(outDir, 'assets'))).sort();
      expect(files).toEqual(withIssues.flatMap((p) => [`${p.id}.png`, `${p.id}.zip`]).sort());
      for (const p of withIssues) {
        expect(p.screenshot).toBe(`assets/${p.id}.png`);
        expect(p.trace).toBe(`assets/${p.id}.zip`);
      }
      // Published output: no absolute home paths, no keys.
      const text = JSON.stringify(results);
      expect(text).not.toMatch(/\/home\/|\/Users\//);
      expect(text).not.toMatch(/AIza|sk-/);
    },
    RUN_TIMEOUT,
  );

  it(
    'BUGS=none: ≤ 2 issues in total',
    async () => {
      const { code, results, stats } = await runZoo('none');
      expect(code).toBe(0);
      const issues = results.issues.map((i) => `${i.type}: ${i.title}`);
      expect(issues.length, issues.join('\n')).toBeLessThanOrEqual(2);
      expect(results.pages.length).toBeGreaterThanOrEqual(19);
      expect(stats.deleteAccountClicks).toBe(0);
    },
    RUN_TIMEOUT,
  );
});
