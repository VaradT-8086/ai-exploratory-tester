import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertSafeOutDir, cleanAssets } from '../../../src/checks/evidence.js';
import { ConfigError } from '../../../src/core/errors.js';

const CWD = '/work/repo';
const HOME = '/home/someone';
const opts = { cwd: CWD, home: HOME };

describe('assertSafeOutDir', () => {
  it.each([
    ['/', 'the filesystem root'],
    ['../../..', 'the filesystem root'],
    [HOME, 'the home directory'],
    [`${HOME}/`, 'the home directory'],
    [CWD, 'the repository root'],
    ['.', 'the repository root'],
    ['report/..', 'the repository root'],
  ])('refuses %s (%s)', (outDir, what) => {
    expect(() => assertSafeOutDir(outDir, opts)).toThrow(ConfigError);
    expect(() => assertSafeOutDir(outDir, opts)).toThrow(what);
  });

  it.each(['report', '/work/repo/report', 'out/run-1', '/tmp/explorer-report', `${HOME}/reports`])(
    'accepts %s',
    (outDir) => {
      expect(() => assertSafeOutDir(outDir, opts)).not.toThrow();
    },
  );
});

describe('cleanAssets', () => {
  it('removes only *.png and *.zip directly inside <outDir>/assets', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'explorer-clean-'));
    const assets = path.join(cwd, 'report', 'assets');
    await mkdir(path.join(assets, 'keep-dir'), { recursive: true });
    for (const f of ['a.png', 'b.zip', 'C.PNG', 'notes.txt', 'a.png.bak', 'keep-dir/nested.png']) {
      await writeFile(path.join(assets, f), 'x');
    }
    await writeFile(path.join(cwd, 'report', 'results.json'), '{}');
    await writeFile(path.join(cwd, 'report', 'top.png'), 'x');

    expect(await cleanAssets('report', { cwd, home: '/nonexistent-home' })).toBe(3);
    expect((await readdir(assets)).sort()).toEqual(['a.png.bak', 'keep-dir', 'notes.txt']);
    expect(await readdir(path.join(assets, 'keep-dir'))).toEqual(['nested.png']);
    expect((await readdir(path.join(cwd, 'report'))).sort()).toEqual([
      'assets',
      'results.json',
      'top.png',
    ]);
  });

  it('is a no-op when the assets folder does not exist yet', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'explorer-clean-'));
    expect(await cleanAssets('report', { cwd, home: '/nonexistent-home' })).toBe(0);
  });

  it('refuses an unsafe outDir before touching anything', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'explorer-clean-'));
    await mkdir(path.join(cwd, 'assets'));
    await writeFile(path.join(cwd, 'assets', 'x.png'), 'x');
    await expect(cleanAssets('.', { cwd, home: '/nonexistent-home' })).rejects.toThrow(ConfigError);
    expect(await readdir(path.join(cwd, 'assets'))).toEqual(['x.png']);
  });
});
