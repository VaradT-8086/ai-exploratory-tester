import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { stabilise, summarise } from '../../../src/agent/mcp.js';
import {
  checkTools,
  cleanSchema,
  isAllowed,
  MODEL_TOOLS,
  toToolDefs,
  type McpTool,
} from '../../../src/agent/tools.js';
import { McpError } from '../../../src/core/errors.js';

/** `listTools()` of the pinned @playwright/mcp 0.0.86, recorded 2026-12-09. */
const TOOLS = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../fixtures/mcp/tools-0.0.86.json'), 'utf8'),
) as McpTool[];
const without = (name: string) => TOOLS.filter((t) => t.name !== name);
const props = (d: { parameters: Record<string, unknown> }) =>
  Object.keys(d.parameters.properties as object);

describe('toToolDefs', () => {
  const defs = toToolDefs(TOOLS);

  it('offers the model exactly the 8 model-facing tools, in a fixed order', () => {
    expect(defs.map((d) => d.name)).toEqual([...MODEL_TOOLS]);
  });

  it('never offers unsafe or orchestrator-only tools', () => {
    const names = defs.map((d) => d.name);
    for (const n of [
      'browser_run_code_unsafe',
      'browser_evaluate',
      'browser_file_upload',
      'browser_network_requests',
      'browser_console_messages',
      'browser_take_screenshot',
      'browser_tabs',
      'browser_close',
    ]) {
      expect(names).not.toContain(n);
    }
    expect(isAllowed('browser_run_code_unsafe')).toBe(false);
    expect(isAllowed('browser_evaluate')).toBe(false);
    expect(isAllowed('browser_network_requests')).toBe(true);
  });

  it('keeps the live schemas (target, not ref) minus $schema and filename', () => {
    const click = defs.find((d) => d.name === 'browser_click');
    expect(click?.parameters.required).toEqual(['target']);
    expect(props(click!)).toContain('target');
    const snap = defs.find((d) => d.name === 'browser_snapshot');
    expect(props(snap!)).not.toContain('filename');
    for (const d of defs) {
      expect(d.parameters.$schema).toBeUndefined();
      expect(JSON.stringify(d.parameters)).not.toContain('"filename"');
    }
  });

  it('cleanSchema drops filename from required too', () => {
    expect(
      cleanSchema({
        type: 'object',
        properties: { a: { type: 'string' }, filename: { type: 'string' } },
        required: ['a', 'filename'],
      }),
    ).toEqual({ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] });
  });
});

describe('checkTools', () => {
  it('accepts the pinned server with no warnings', () => {
    expect(checkTools(TOOLS)).toEqual([]);
  });

  it('fails loudly, naming the tool, when a required one is missing', () => {
    expect(() => checkTools(without('browser_fill_form'))).toThrow(McpError);
    expect(() => checkTools(without('browser_fill_form'))).toThrow(
      /browser_fill_form.*@playwright\/mcp 0\.0\.86/,
    );
  });

  it('fails when an argument replay relies on was renamed (target → ref)', () => {
    const renamed = TOOLS.map((t) =>
      t.name === 'browser_click'
        ? {
            ...t,
            inputSchema: JSON.parse(
              JSON.stringify(t.inputSchema).replaceAll('"target"', '"ref"'),
            ) as Record<string, unknown>,
          }
        : t,
    );
    expect(() => checkTools(renamed)).toThrow(/browser_click\.target/);
    const noValue = TOOLS.map((t) =>
      t.name === 'browser_fill_form'
        ? {
            ...t,
            inputSchema: JSON.parse(
              JSON.stringify(t.inputSchema).replaceAll('"value"', '"text"'),
            ) as Record<string, unknown>,
          }
        : t,
    );
    expect(() => checkTools(noValue)).toThrow(/browser_fill_form\.fields\[\]\.value/);
  });

  it('only warns when an optional tool is missing', () => {
    expect(checkTools(without('browser_wait_for'))).toEqual([
      'MCP tool browser_wait_for is not available; continuing without it',
    ]);
  });
});

describe('summarise / stabilise', () => {
  it('summarises a tool result in one line of at most 200 chars', () => {
    const click = {
      ok: true,
      images: [],
      text: "### Ran Playwright code\n```js\nawait page.getByRole('button', { name: 'Send message' }).click();\n```\n### Page\n- Page URL: http://x/contact",
    };
    expect(summarise(click)).toBe(
      "await page.getByRole('button', { name: 'Send message' }).click();",
    );
    expect(
      summarise({
        ok: true,
        images: [],
        text: '### Result\n5. [POST] http://x/api/contact => [400] Bad Request',
      }),
    ).toBe('5. [POST] http://x/api/contact => [400] Bad Request');
    expect(
      summarise({
        ok: false,
        images: [],
        text: '### Error\nError: Ref e9 not found in the current page snapshot.',
      }),
    ).toBe('Error: Ref e9 not found in the current page snapshot.');
    expect(summarise({ ok: true, images: [], text: `await ${'x'.repeat(300)}` })).toHaveLength(200);
  });

  it('removes the timestamps in auto-named output files', () => {
    expect(stabilise('- [Snapshot](out/page-2026-12-08T20-02-47-346Z.yml)')).toBe(
      '- [Snapshot](out/page-<time>.yml)',
    );
  });
});
