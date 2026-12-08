import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../../src/core/errors.js';
import { buildReport, parseResults, traceDirFor } from '../../../src/report/build.js';
import { fixtureResult } from '../../fixtures/report/result.js';

const CLIENT = path.resolve(import.meta.dirname, '../../../src/report/client.js');
const tmp = () => mkdtemp(path.join(tmpdir(), 'report-build-'));

describe('buildReport', () => {
  it('writes index.html next to results.json from the file alone', async () => {
    const dir = await tmp();
    const file = path.join(dir, 'results.json');
    await writeFile(file, JSON.stringify(fixtureResult(), null, 2));
    const html = await buildReport(file, dir, { cwd: path.dirname(dir) });
    expect(html).toBe(path.join(dir, 'index.html'));
    const text = await readFile(html, 'utf8');
    expect(text.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(text).toContain(`show-trace ${path.basename(dir)}/assets/prod.zip`);
    expect(text).toContain(await readFile(CLIENT, 'utf8'));
  });

  it('rejects a missing file, bad JSON and other versions with ConfigError', async () => {
    const dir = await tmp();
    await expect(buildReport(path.join(dir, 'nope.json'), dir)).rejects.toThrow(
      /Cannot read .*ENOENT/,
    );
    const bad = path.join(dir, 'bad.json');
    await writeFile(bad, '{ nope');
    await expect(buildReport(bad, dir)).rejects.toBeInstanceOf(ConfigError);
    const v2 = path.join(dir, 'v2.json');
    await writeFile(v2, JSON.stringify({ ...fixtureResult(), version: 2 }));
    await expect(buildReport(v2, dir)).rejects.toThrow(/v2\.json: version/);
  });
});

describe('parseResults', () => {
  it('names the first bad field', () => {
    const r = fixtureResult() as unknown as { issues: { severity: string }[] };
    r.issues[0]!.severity = 'blocker';
    expect(() => parseResults(r)).toThrow(/results\.json: issues\.0\.severity/);
  });
  it('keeps fields it does not check', () => {
    expect(parseResults(fixtureResult())).toEqual(fixtureResult());
  });
});

describe('traceDirFor', () => {
  it('is relative with forward slashes, empty for cwd, undefined outside cwd', () => {
    expect(traceDirFor('/w/report', '/w')).toBe('report');
    expect(traceDirFor('out/run 1', '/w')).toBe('out/run 1');
    expect(traceDirFor('/w', '/w')).toBe('');
    expect(traceDirFor('/elsewhere/report', '/w')).toBeUndefined();
  });
});

describe('client.js', () => {
  it('stays within 250 lines and never builds HTML from strings', async () => {
    const src = await readFile(CLIENT, 'utf8');
    expect(src.trimEnd().split('\n').length).toBeLessThanOrEqual(250);
    expect(src).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
    expect(src).not.toMatch(/<\/script/i);
  });
});
