import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { actForm, deriveTemplate, submitIndex } from '../../../src/agent/act.js';
import { codeLines } from '../../../src/agent/mcp.js';
import { loadPrompt } from '../../../src/agent/prompts.js';
import { snapshotYaml } from '../../../src/agent/snapshot.js';
import { toToolDefs, type McpTool } from '../../../src/agent/tools.js';
import { BudgetExceeded } from '../../../src/core/errors.js';
import type { FormRecord, InputSet, McpCall } from '../../../src/core/types.js';
import type { ChatReply, Msg } from '../../../src/llm/provider.js';
import { FakeProvider } from '../../../src/llm/fake.js';
import { FakeMcp, mcpFixture } from '../../helpers/fake-mcp.js';

const TOOLS = toToolDefs(
  JSON.parse(
    readFileSync(path.resolve(import.meta.dirname, '../../fixtures/mcp/tools-0.0.86.json'), 'utf8'),
  ) as McpTool[],
);
const SNAP = mcpFixture('snapshot-contact.txt');
const YAML = snapshotYaml(SNAP);
const form: FormRecord = {
  id: 'f1',
  pageId: 'p1',
  url: 'http://localhost:3000/contact',
  fields: [
    { label: 'name', role: 'textbox', name: 'name', required: true },
    { label: 'email', role: 'textbox', name: 'email', required: true },
    { label: 'message', role: 'textbox', name: 'message', required: true },
  ],
  actionLog: [],
  results: [],
};
const set: InputSet = {
  name: 'valid message',
  kind: 'realistic',
  values: { 'Your name': 'Ada', 'Your email': 'ada@example.com', Message: 'Hello' },
};
const scope = {
  allowedDomains: ['localhost'],
  includeRe: [/^\//],
  excludeRe: [/^\/admin/],
};
const denyRe = [/delete/i, /log ?out/i];
const code = (...lines: string[]) =>
  `### Ran Playwright code\n\`\`\`js\n${lines.join('\n')}\n\`\`\`\n### Page\n- Page URL: http://localhost:3000/contact`;
const call = (name: string, args: Record<string, unknown>, id = name): ChatReply => ({
  toolCalls: [{ id, name, args }],
  usage: { input: 1, output: 1 },
});
const text = (t: string): ChatReply => ({ text: t, usage: { input: 1, output: 1 } });

const fill = {
  fields: [
    { target: 'e29', name: 'Your name', type: 'textbox', value: 'Ada' },
    { target: 'e32', name: 'Your email', type: 'textbox', value: 'ada@example.com' },
    { target: 'e35', name: 'Message', type: 'textbox', value: 'Hello' },
  ],
};
const mcp = () =>
  new FakeMcp(
    {
      browser_snapshot: () => SNAP,
      browser_fill_form: () =>
        code(
          "await page.locator('#name').fill('Ada');",
          "await page.locator('#email').fill('ada@example.com');",
          "await page.locator('#message').fill('Hello');",
        ),
      browser_click: () =>
        code("await page.getByRole('button', { name: 'Send message' }).click();"),
      browser_navigate: () => code("await page.goto('http://localhost:3000/contact');"),
      browser_press_key: () => code("await page.keyboard.press('Enter');"),
    },
    TOOLS,
  );
const opts = (extra = {}) => ({
  maxAgentSteps: 6,
  scope,
  denyRe,
  snapshot: YAML,
  yaml: YAML,
  ...extra,
});
const toolMsgs = (msgs: Msg[]) =>
  msgs.filter((m): m is Extract<Msg, { role: 'tool' }> => m.role === 'tool');

describe('actForm', () => {
  it('runs the loop until DONE and returns the log, template and the mark before submit', async () => {
    const llm = new FakeProvider()
      .enqueue('act', call('browser_fill_form', fill, 'c1'))
      .enqueue(
        'act',
        call('browser_click', { element: 'Send message button', target: 'e36' }, 'c2'),
      )
      .enqueue('act', text('DONE: the form shows "Thanks, Ada"'));
    const m = mcp();
    let marks = 0;
    const out = await actForm(form, set, m, llm, opts({ mark: () => Promise.resolve(++marks) }));

    expect(out).toMatchObject({ stop: 'done', done: 'the form shows "Thanks, Ada"', steps: 3 });
    expect(out.log.map((c) => c.tool)).toEqual(['browser_fill_form', 'browser_click']);
    expect(m.actionLog).toEqual(out.log);
    expect(out.template.map((c) => c.tool)).toEqual(['browser_fill_form', 'browser_click']);
    expect(out.template[0]?.code).toHaveLength(3);
    expect(out.submitMark).toBe(1);
    expect(marks).toBe(1);

    const first = llm.calls[0];
    expect(first).toMatchObject({ purpose: 'act', promptVersion: 'act.v1', temperature: 0.2 });
    expect(first?.system).toBe(loadPrompt('act.v1'));
    expect(first?.tools?.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    const user = first?.messages[0];
    const content = user && 'content' in user ? user.content : '';
    expect(content).toContain('"Your email": "ada@example.com"');
    expect(content).toContain('button "Send message"');
    // The last request carries the whole conversation: tool results answer their call ids.
    const last = llm.calls[2]?.messages ?? [];
    expect(toolMsgs(last).map((t) => [t.toolCallId, t.name])).toEqual([
      ['c1', 'browser_fill_form'],
      ['c2', 'browser_click'],
    ]);
    expect(last[1]).toMatchObject({ role: 'assistant', toolCalls: [{ id: 'c1' }] });
  });

  it('caps every tool result sent to the model at 6k characters', async () => {
    const big = SNAP.replace('```yaml\n', `\`\`\`yaml\n${'- generic\n'.repeat(3000)}`);
    const m = new FakeMcp({ browser_snapshot: () => big }, TOOLS);
    const llm = new FakeProvider()
      .enqueue('act', call('browser_snapshot', {}))
      .enqueue('act', text('DONE: nothing'));
    await actForm(form, set, m, llm, opts());
    const t = toolMsgs(llm.calls[1]?.messages ?? [])[0];
    expect(t?.content.length).toBeLessThanOrEqual(6000);
    expect(t?.content).toContain('button "Send message"');
  });

  it('refuses out-of-scope navigation, denylisted clicks and other tools without calling MCP', async () => {
    const llm = new FakeProvider()
      .enqueue('act', {
        toolCalls: [
          { id: 'a', name: 'browser_navigate', args: { url: 'https://example.org/' } },
          { id: 'b', name: 'browser_navigate', args: { url: '/admin/users' } },
          { id: 'c', name: 'browser_click', args: { element: 'Delete account', target: 'e9' } },
          {
            id: 'd',
            name: 'browser_click',
            args: { target: "getByRole('button', { name: 'Log out' })" },
          },
          { id: 'e', name: 'browser_evaluate', args: { function: '() => 1' } },
          { id: 'f', name: 'browser_network_requests', args: { static: false } },
          { id: 'g', name: 'browser_navigate', args: { url: '/contact' } },
        ],
        usage: { input: 1, output: 1 },
      })
      .enqueue('act', text('DONE: gave up'));
    const m = mcp();
    const out = await actForm(form, set, m, llm, opts());
    expect(m.calls.map((c) => c.name)).toEqual(['browser_navigate']);
    expect(m.calls[0]?.args).toEqual({ url: '/contact' });
    const replies = toolMsgs(llm.calls[1]?.messages ?? []).map((t) => t.content);
    expect(replies.slice(0, 6)).toEqual([
      'Error: navigation to https://example.org/ is outside the allowed scope',
      'Error: navigation to http://localhost:3000/admin/users is outside the allowed scope',
      expect.stringMatching(/^Error: clicking "Delete account" is not allowed/),
      expect.stringMatching(/^Error: clicking "getByRole.*Log out.*" is not allowed/),
      'Error: tool browser_evaluate is not available',
      'Error: tool browser_network_requests is not available',
    ]);
    expect(out.log.filter((c) => !c.ok).map((c) => c.summary)).toHaveLength(6);
    expect(out.template).toEqual([]);
    expect(out.submitMark).toBeUndefined();
  });

  it('refuses a click whose ref names a denylisted element in the snapshot', async () => {
    const yaml = `${YAML}\n  - button "Delete account" [ref=e99] [cursor=pointer]`;
    const llm = new FakeProvider()
      .enqueue('act', call('browser_click', { element: 'the red button', target: 'e99' }))
      .enqueue('act', text('DONE: x'));
    const m = mcp();
    await actForm(form, set, m, llm, opts({ yaml }));
    expect(m.calls).toEqual([]);
  });

  it('nudges once when the model replies without DONE, then stops', async () => {
    const llm = new FakeProvider()
      .enqueue('act', text('I filled the form.'))
      .enqueue('act', text('DONE: submitted'));
    const out = await actForm(form, set, mcp(), llm, opts());
    expect(out).toMatchObject({ stop: 'done', done: 'submitted', steps: 2 });
    const nudge = llm.calls[1]?.messages.at(-1);
    expect(nudge && 'content' in nudge ? nudge.content : '').toMatch(/reply with `DONE:/);

    const stubborn = new FakeProvider()
      .enqueue('act', text('Hmm.'))
      .enqueue('act', text('Still no.'));
    const out2 = await actForm(form, set, mcp(), stubborn, opts());
    expect(out2).toMatchObject({ stop: 'no-done', done: 'Still no.', steps: 2 });
  });

  it('stops after maxAgentSteps LLM calls', async () => {
    const llm = new FakeProvider();
    for (let i = 0; i < 3; i++) llm.enqueue('act', call('browser_snapshot', {}, `s${i}`));
    const out = await actForm(form, set, mcp(), llm, opts({ maxAgentSteps: 3 }));
    expect(out).toMatchObject({ stop: 'max-steps', steps: 3, done: 'stopped after 3 steps' });
    expect(llm.pending('act')).toBe(0);
  });

  it('lets a BudgetExceeded from the provider propagate, keeping the log so far', async () => {
    const llm = new FakeProvider()
      .enqueue('act', call('browser_fill_form', fill))
      .enqueue('act', () => {
        throw new BudgetExceeded('max-llm-calls');
      });
    const m = mcp();
    await expect(actForm(form, set, m, llm, opts())).rejects.toThrow(BudgetExceeded);
    expect(m.actionLog?.map((c) => c.tool)).toEqual(['browser_fill_form']);
  });
});

const entry = (
  tool: string,
  args: Record<string, unknown>,
  codeLine?: string,
  ok = true,
): McpCall => ({
  tool,
  args,
  ok,
  summary: '',
  ms: 0,
  ...(codeLine && { code: [codeLine] }),
});

describe('deriveTemplate', () => {
  it('keeps the interactions up to the last button click, skipping failures and reads', () => {
    const log = [
      entry('browser_navigate', { url: '/x' }),
      entry('browser_snapshot', {}),
      entry('browser_fill_form', { fields: [] }, "await page.locator('#a').fill('1');"),
      entry(
        'browser_click',
        { target: 'e5' },
        "await page.getByRole('checkbox', { name: 'Terms' }).check();",
      ),
      entry('browser_click', { target: 'e6' }, '', false),
      entry(
        'browser_click',
        { target: 'e7' },
        "await page.getByRole('button', { name: 'Go' }).click();",
      ),
      entry('browser_snapshot', {}),
    ];
    expect(submitIndex(log)).toBe(5);
    const { template } = deriveTemplate(log);
    expect(template.map((c) => c.args.target ?? c.tool)).toEqual(['browser_fill_form', 'e5', 'e7']);
  });

  it('treats Enter and type-with-submit as submits, and has no template without one', () => {
    expect(submitIndex([entry('browser_type', { text: 'x', submit: true })])).toBe(0);
    expect(
      submitIndex([
        entry('browser_type', { text: 'x' }),
        entry('browser_press_key', { key: 'Enter' }),
      ]),
    ).toBe(1);
    expect(deriveTemplate([entry('browser_fill_form', {})]).template).toEqual([]);
    // A click on something that isn't a button is the fallback.
    expect(
      submitIndex([
        entry('browser_click', { target: 'e1' }, "await page.getByText('Go').click();"),
      ]),
    ).toBe(0);
  });
});

describe('codeLines', () => {
  it('reads the Playwright code block of a tool result', () => {
    expect(codeLines(code('// Press Enter', "await page.keyboard.press('Enter');"))).toEqual([
      "await page.keyboard.press('Enter');",
    ]);
    expect(codeLines('### Result\nnothing')).toEqual([]);
  });
});
