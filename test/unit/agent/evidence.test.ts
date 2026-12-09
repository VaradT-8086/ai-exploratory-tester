import { describe, expect, it } from 'vitest';
import {
  collectEvidence,
  excerptOf,
  markBefore,
  pageMessages,
  parseConsole,
  isBlockedEntry,
  parseRequests,
} from '../../../src/agent/evidence.js';
import { snapshotYaml } from '../../../src/agent/snapshot.js';
import type { McpCall } from '../../../src/core/types.js';
import { FakeMcp, mcpFixture } from '../../helpers/fake-mcp.js';

// Shapes recorded from @playwright/mcp 0.0.86 on bug-zoo.
const NET_BEFORE = `### Result
17. [GET] http://localhost:3000/api/reviews/1 => [500] Internal Server Error

Note: 5 static requests not shown, run with "static" option to see them.`;
const NET_AFTER = `### Result
17. [GET] http://localhost:3000/api/reviews/1 => [500] Internal Server Error
19. [POST] http://localhost:3000/api/cart => [201] Created
20. [GET] http://localhost:3000/api/gone => [FAILED] net::ERR_CONNECTION_REFUSED`;
const CONSOLE = `### Result
Total messages: 3 (Errors: 3, Warnings: 0)

[ERROR] Failed to load resource: the server responded with a status of 500 (Internal Server Error) @ http://localhost:3000/api/reviews/1:1
TypeError: Cannot read properties of undefined (reading 'map')
    at http://localhost:3000/js/app.js:102:48
    at http://localhost:3000/js/app.js:116:3
[WARNING] something minor
`;

describe('parsers', () => {
  it('reads numbered request lines, with or without a status', () => {
    const r = parseRequests(NET_AFTER);
    expect(r.map((x) => [x.n, x.method, x.status])).toEqual([
      [17, 'GET', 500],
      [19, 'POST', 201],
      [20, 'GET', undefined],
    ]);
    expect(r[1]?.line).toBe('[POST] http://localhost:3000/api/cart => [201] Created');
    expect(parseRequests('### Result\n\nNote: 4 static requests not shown')).toEqual([]);
  });

  it('reads console errors and tags uncaught exceptions with their first frame', () => {
    expect(parseConsole(CONSOLE)).toEqual([
      expect.stringMatching(/^\[ERROR\] Failed to load resource/),
      "[uncaught] TypeError: Cannot read properties of undefined (reading 'map') at http://localhost:3000/js/app.js:102:48",
    ]);
    expect(parseConsole('### Result\nTotal messages: 0 (Errors: 0, Warnings: 0)\n')).toEqual([]);
  });

  it('pulls status messages to the top of a ref-free excerpt', () => {
    const yaml = `${snapshotYaml(mcpFixture('snapshot-contact.txt'))}`.replace(
      '      - status',
      '      - status [ref=e46]: "RangeError: Cannot encode character"',
    );
    expect(pageMessages(yaml)).toEqual(['- status: "RangeError: Cannot encode character"']);
    const ex = excerptOf(yaml, ['Your name']);
    expect(ex.startsWith('- status: "RangeError')).toBe(true);
    expect(ex).not.toMatch(/\[ref=|\[cursor=/);
    expect(ex).toContain('button "Send message"');
    expect(ex.length).toBeLessThanOrEqual(2000);
    expect(
      excerptOf(`- main:\n${`  - generic: ${'x'.repeat(100)}\n`.repeat(500)}`, []).length,
    ).toBeLessThanOrEqual(2000);
  });
});

describe('markBefore / collectEvidence', () => {
  const mcp = (net: string[]) =>
    new FakeMcp({
      browser_network_requests: (_a, n) => net[Math.min(n, net.length - 1)] ?? '',
      browser_console_messages: (_a, n) =>
        n === 0
          ? '### Result\nTotal messages: 1 (Errors: 1, Warnings: 0)\n\n[ERROR] Failed to load resource: 500 @ http://localhost:3000/api/reviews/1:1'
          : CONSOLE,
      browser_snapshot: () =>
        mcpFixture('snapshot-contact.txt').replace(
          '      - status',
          '      - status [ref=e46]: Added -1 × Canvas Backpack (-$49.00).',
        ),
    });

  it('keeps only what happened after the mark, outside the action log', async () => {
    const m = mcp([NET_BEFORE, NET_AFTER, NET_AFTER]);
    const log: McpCall[] = [];
    m.actionLog = log;
    const mark = await markBefore(m);
    expect(mark).toEqual({ lastRequest: 17, consoleErrors: 1 });
    const slept: number[] = [];
    const ev = await collectEvidence(m, mark, {
      anchors: ['Your name'],
      sleep: (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
    });
    expect(ev.status).toBe(201);
    expect(ev.url).toBe('http://localhost:3000/contact');
    expect(ev.requests).toEqual([
      '[POST] http://localhost:3000/api/cart => [201] Created',
      '[GET] http://localhost:3000/api/gone => [FAILED] net::ERR_CONNECTION_REFUSED',
    ]);
    // The page-load 500 (B03) came before the mark, so it isn't the form's.
    expect(ev.failedRequests).toEqual([
      '[GET] http://localhost:3000/api/gone => [FAILED] net::ERR_CONNECTION_REFUSED',
    ]);
    expect(ev.consoleErrors).toEqual([expect.stringMatching(/^\[uncaught\] TypeError/)]);
    expect(ev.snapshotExcerpt?.startsWith('- status: Added -1')).toBe(true);
    expect(slept).toEqual([250]); // settled on the second read
    expect(log).toEqual([]);
    expect(m.calls.every((c) => c.args.all === true || c.name === 'browser_snapshot')).toBe(true);
  });

  it('gives up waiting after 2 s when the submit made no request', async () => {
    const m = mcp([NET_BEFORE]);
    let waited = 0;
    const ev = await collectEvidence(
      m,
      { lastRequest: 17, consoleErrors: 3 },
      {
        anchors: [],
        sleep: (ms) => {
          waited += ms;
          return Promise.resolve();
        },
      },
    );
    expect(waited).toBe(2000);
    expect(ev.requests).toEqual([]);
    expect(ev.status).toBeUndefined();
    expect(ev.consoleErrors).toEqual([]);
  });
});

describe('screenshotTo', () => {
  it('writes the PNG the tool returns into assets/, outside the action log', async () => {
    const { mkdtemp, readFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const { screenshotTo } = await import('../../../src/agent/evidence.js');
    const dir = await mkdtemp(path.join(tmpdir(), 'shot-'));
    try {
      const png = Buffer.from('fake-png');
      const m = new FakeMcp({
        browser_take_screenshot: () => ({
          ok: true,
          text: '',
          images: [{ data: png.toString('base64'), mimeType: 'image/png' }],
        }),
      });
      const log: McpCall[] = [];
      m.actionLog = log;
      expect(await screenshotTo(m, dir, 'form-f1-2')).toBe('assets/form-f1-2.png');
      expect(await readFile(path.join(dir, 'assets/form-f1-2.png'))).toEqual(png);
      expect(log).toEqual([]);
      const none = new FakeMcp({
        browser_take_screenshot: () => ({ ok: false, text: 'x', images: [] }),
      });
      expect(await screenshotTo(none, dir, 'x')).toBeUndefined();
      const missing = new FakeMcp({});
      expect(await screenshotTo(missing, dir, 'y')).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('isBlockedEntry', () => {
  const entry = (url: string, status?: number) => ({
    n: 1,
    method: 'GET',
    url,
    ...(status !== undefined && { status }),
    line: `[GET] ${url}`,
  });
  it('is a status-less request to a host outside a local-only scope', () => {
    expect(isBlockedEntry(entry('https://github.com/x'), ['localhost'])).toBe(true);
  });
  it('is not a request with a status, to an allowed host, or in a non-local scope', () => {
    expect(isBlockedEntry(entry('https://github.com/x', 200), ['localhost'])).toBe(false);
    expect(isBlockedEntry(entry('http://localhost:3000/api'), ['localhost'])).toBe(false);
    expect(isBlockedEntry(entry('https://github.com/x'), ['localhost', 'github.com'])).toBe(false);
  });
});
