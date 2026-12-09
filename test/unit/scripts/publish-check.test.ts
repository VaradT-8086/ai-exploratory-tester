import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { copyPublishable, main, scanText, secretValues } from '../../../scripts/publish-check.js';
import { FAKE_GOOGLE_KEY, FAKE_OPENAI_KEY } from '../../helpers/fake-keys.js';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'explorer-publish-'));

function report(extra: Record<string, string> = {}): string {
  const dir = tmp();
  mkdirSync(path.join(dir, 'assets'));
  const files: Record<string, string> = {
    'index.html': '<html>report</html>',
    'results.json': '{"version":1}',
    'assets/p1.png': 'png',
    'assets/p1.zip': 'trace with /home/runner/work/x/src/crawler.ts',
    'assets/notes.txt': 'not an asset',
    ...extra,
  };
  for (const [f, body] of Object.entries(files)) writeFileSync(path.join(dir, f), body);
  return dir;
}

const run = (argv: string[], env: NodeJS.ProcessEnv = {}) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = main(
    argv,
    env,
    (s) => out.push(s),
    (s) => err.push(s),
  );
  return { code, out: out.join(''), err: err.join('') };
};

describe('scanText', () => {
  it('names key patterns, exact secret values and absolute paths, never the match', () => {
    expect(scanText(`x ${FAKE_GOOGLE_KEY} y`, [])).toEqual(['Google API key pattern']);
    expect(scanText(`x ${FAKE_OPENAI_KEY}`, [])).toEqual(['OpenAI key pattern']);
    expect(scanText('token=plain-secret-value', ['plain-secret-value'])).toEqual([
      'an API-key env value',
    ]);
    expect(scanText('/home/someone/projects/a', [])).toEqual(['absolute path /home/']);
    expect(scanText('/Users/me/a and C:\\Users\\me', [])).toEqual([
      'absolute path /Users/',
      'Windows user path',
    ]);
    expect(scanText('see /home/runner/work/repo', [])).toEqual([
      'absolute path /home/',
      'CI runner path',
    ]);
    expect(scanText('file:///tmp/x', [])).toEqual(['file:/// URL']);
  });

  it('is clean for ordinary report text; short secrets are ignored', () => {
    expect(scanText('<img src="assets/p1.png"> /products/1 img-src \'self\' file:', [])).toEqual(
      [],
    );
    expect(scanText('abc', ['abc'])).toEqual([]);
  });

  it('--keys-only ignores paths but still finds keys', () => {
    expect(scanText('/home/runner/work/x', [], true)).toEqual([]);
    expect(scanText(FAKE_GOOGLE_KEY, [], true)).toEqual(['Google API key pattern']);
  });
});

describe('secretValues', () => {
  it('takes only the set API-key env vars', () => {
    expect(
      secretValues({ GEMINI_API_KEY: 'g-value', OPENAI_API_KEY: '', HOME: '/home/x' }),
    ).toEqual(['g-value']);
  });
});

describe('copyPublishable', () => {
  it('copies index.html, results.json and the PNGs only: no traces, nothing else', () => {
    const site = path.join(tmp(), '_site');
    expect(copyPublishable(report(), site)).toEqual([
      'index.html',
      'results.json',
      'assets/p1.png',
    ]);
    expect(readdirSync(path.join(site, 'assets'))).toEqual(['p1.png']);
  });

  it('refuses a non-empty site folder and a report without results.json', () => {
    const site = tmp();
    writeFileSync(path.join(site, 'old.html'), 'x');
    expect(() => copyPublishable(report(), site)).toThrow('new or empty');
    const bare = tmp();
    writeFileSync(path.join(bare, 'index.html'), 'x');
    expect(() => copyPublishable(bare, path.join(tmp(), 's'))).toThrow('results.json is missing');
  });
});

describe('main', () => {
  it('exit 0 for a clean report (the trace with a runner path is not copied)', () => {
    const site = path.join(tmp(), '_site');
    const r = run([report(), site]);
    expect(r).toEqual({
      code: 0,
      out: 'publish-check: 3 files copied (no traces), 0 hits\n',
      err: '',
    });
  });

  it('exit 1 with file and rule for a key or a path, without printing the secret', () => {
    const secret = 'my-real-looking-secret-123';
    const r = run(
      [
        report({ 'results.json': `{"a":"${secret}","b":"/home/someone/x"}` }),
        path.join(tmp(), 's'),
      ],
      {
        GEMINI_API_KEY: secret,
      },
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain('publish-check: results.json: absolute path /home/');
    expect(r.err).toContain('publish-check: results.json: an API-key env value');
    expect(r.err + r.out).not.toContain(secret);
  });

  it('--keys-only scans every file, allows runner paths, finds a key in a trace', () => {
    const dir = report();
    expect(run(['--keys-only', dir]).code).toBe(0);
    writeFileSync(path.join(dir, 'assets', 'p2.network'), `{"h":"${FAKE_GOOGLE_KEY}"}`);
    const r = run(['--keys-only', dir]);
    expect(r.code).toBe(1);
    expect(r.err).toBe('publish-check: assets/p2.network: Google API key pattern\n');
  });

  it('exit 2 for bad usage', () => {
    expect(run([]).code).toBe(2);
    expect(run(['--keys-only']).code).toBe(2);
    expect(existsSync('_site')).toBe(false);
  });
});
