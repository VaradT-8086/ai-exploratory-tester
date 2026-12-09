import { describe, expect, it } from 'vitest';
import {
  keyFor,
  locatorOf,
  replayArgs,
  replayForm,
  resolveRef,
  substitute,
} from '../../../src/agent/replay.js';
import { snapshotYaml } from '../../../src/agent/snapshot.js';
import type { InputSet, McpCall } from '../../../src/core/types.js';
import { FakeMcp, mcpFixture } from '../../helpers/fake-mcp.js';

const realistic: InputSet = {
  name: 'valid',
  kind: 'realistic',
  values: {
    Name: 'Ada Lovelace',
    Email: 'ada@example.com',
    Password: 'correct-horse-42',
    'Confirm password': 'correct-horse-42',
  },
};
const edge = (values: Record<string, string>): InputSet => ({ name: 'edge', kind: 'edge', values });
const SIGNUP = snapshotYaml(mcpFixture('snapshot-signup.txt'));

const fillStep: McpCall = {
  tool: 'browser_fill_form',
  args: {
    fields: [
      { target: 'e28', name: 'Name', type: 'textbox', value: 'Ada Lovelace' },
      { target: 'e31', name: 'email', type: 'textbox', value: 'ada@example.com' },
      { target: 'e34', name: 'Password field', type: 'textbox', value: 'correct-horse-42' },
      { target: 'e37', name: 'Confirm password', type: 'textbox', value: 'correct-horse-42' },
    ],
  },
  ok: true,
  summary: '',
  ms: 1,
  code: [
    "await page.getByRole('textbox', { name: 'Name' }).fill('Ada Lovelace');",
    "await page.getByRole('textbox', { name: 'Email' }).fill('ada@example.com');",
    "await page.getByRole('textbox', { name: 'Password', exact: true }).fill('correct-horse-42');",
    "await page.getByRole('textbox', { name: 'Confirm password' }).fill('correct-horse-42');",
  ],
};
const clickStep: McpCall = {
  tool: 'browser_click',
  args: { element: 'Sign up button', target: 'e38' },
  ok: true,
  summary: '',
  ms: 1,
  code: ["await page.getByRole('button', { name: 'Sign up' }).click();"],
};

describe('locatorOf', () => {
  it('reads the locator a code line acted on', () => {
    expect(locatorOf("await page.locator('#name').fill('Ada');")).toBe("locator('#name')");
    expect(locatorOf(clickStep.code?.[0] ?? '')).toBe("getByRole('button', { name: 'Sign up' })");
    expect(locatorOf("await page.getByRole('textbox').nth(2).fill('x.click(');")).toBe(
      "getByRole('textbox').nth(2)",
    );
    expect(locatorOf("await page.getByLabel('Terms').setChecked(true);")).toBe(
      "getByLabel('Terms')",
    );
    expect(locatorOf("await page.keyboard.press('Enter');")).toBeUndefined();
    expect(locatorOf("await page.goto('http://x');")).toBeUndefined();
  });
});

describe('keyFor / substitute', () => {
  it('matches by name exactly, then case-insensitively', () => {
    expect(keyFor('Email', 'whatever', realistic)).toBe('Email');
    expect(keyFor('email', 'whatever', realistic)).toBe('Email');
  });

  it('falls back to a unique recorded value, then a looser name match', () => {
    expect(keyFor('E-mail address', 'ada@example.com', realistic)).toBe('Email');
    // Two keys hold the same value: the name decides, the most specific key wins.
    expect(keyFor('Password field', 'correct-horse-42', realistic)).toBe('Password');
    expect(keyFor('confirm-password', 'correct-horse-42', realistic)).toBe('Confirm password');
    expect(keyFor('Nickname', 'x', realistic)).toBeUndefined();
    expect(keyFor(undefined, 'Ada Lovelace', realistic)).toBe('Name');
  });

  it('uses the set value when the set covers the key, else keeps the realistic value', () => {
    expect(substitute('Password', 'correct-horse-42', realistic, edge({ Password: '' }))).toBe('');
    expect(substitute('Name', 'Ada Lovelace', realistic, edge({ Password: '' }))).toBe(
      'Ada Lovelace',
    );
    expect(substitute('Nickname', 'x', realistic, edge({ Nickname: 'y' }))).toBe('x');
  });
});

describe('resolveRef', () => {
  it('finds a ref by exact name, then by the longest name the description contains', () => {
    expect(resolveRef(SIGNUP, 'Email')).toMatch(/^f?\d*e\d+$/);
    expect(resolveRef(SIGNUP, 'Sign up button')).toBe(
      /button "Sign up" \[ref=(\w+)\]/.exec(SIGNUP)?.[1],
    );
    expect(resolveRef(SIGNUP, 'Confirm password field')).toBe(
      /textbox "Confirm password" \[ref=(\w+)\]/.exec(SIGNUP)?.[1],
    );
    expect(resolveRef(SIGNUP, 'Nothing here')).toBeUndefined();
    expect(resolveRef(SIGNUP, undefined)).toBeUndefined();
  });
});

describe('replayArgs', () => {
  it('puts the recorded locators in place of refs and substitutes the values', () => {
    const set = edge({ Password: '', 'Confirm password': '' });
    const args = replayArgs(fillStep, SIGNUP, realistic, set) as {
      fields: { target: string; value: string; name: string }[];
    };
    expect(args.fields.map((f) => [f.target, f.value])).toEqual([
      ["getByRole('textbox', { name: 'Name' })", 'Ada Lovelace'],
      ["getByRole('textbox', { name: 'Email' })", 'ada@example.com'],
      ["getByRole('textbox', { name: 'Password', exact: true })", ''],
      ["getByRole('textbox', { name: 'Confirm password' })", ''],
    ]);
    // The template itself is untouched.
    expect((fillStep.args.fields as { value: string }[])[2]?.value).toBe('correct-horse-42');
    expect(replayArgs(clickStep, SIGNUP, realistic, set).target).toBe(
      "getByRole('button', { name: 'Sign up' })",
    );
  });

  it('re-resolves refs by description when there is no usable code line', () => {
    const step = { ...fillStep, code: ['await page.keyboard.press("Tab");'] };
    const args = replayArgs(step, SIGNUP, realistic, edge({})) as {
      fields: { target: string }[];
    };
    // Counts differ, so names are looked up in the fresh snapshot ("Password field" → Password).
    expect(args.fields[0]?.target).toBe(/textbox "Name" \[ref=(\w+)\]/.exec(SIGNUP)?.[1]);
    expect(args.fields[2]?.target).toBe(/textbox "Password" \[ref=(\w+)\]/.exec(SIGNUP)?.[1]);
    const click = { ...clickStep, code: [] };
    expect(replayArgs(click, SIGNUP, realistic, edge({})).target).toBe(
      /button "Sign up" \[ref=(\w+)\]/.exec(SIGNUP)?.[1],
    );
    const unknown = { ...clickStep, args: { target: 'e1' }, code: [] };
    expect(replayArgs(unknown, SIGNUP, realistic, edge({})).target).toBe('e1');
  });

  it('substitutes type text and a single select value', () => {
    const type: McpCall = {
      tool: 'browser_type',
      args: { element: 'Name', target: 'e1', text: 'Ada Lovelace', submit: true },
      ok: true,
      summary: '',
      ms: 0,
      code: [
        "await page.locator('#name').fill('Ada Lovelace');",
        "await page.locator('#name').press('Enter');",
      ],
    };
    expect(replayArgs(type, SIGNUP, realistic, edge({ Name: '😀' }))).toEqual({
      element: 'Name',
      target: "locator('#name')",
      text: '😀',
      submit: true,
    });
    const sel: McpCall = {
      tool: 'browser_select_option',
      args: { element: 'Country', target: 'e2', values: ['France'] },
      ok: true,
      summary: '',
      ms: 0,
    };
    const r = { ...realistic, values: { Country: 'France' } };
    expect(replayArgs(sel, SIGNUP, r, edge({ Country: '' })).values).toEqual(['']);
  });
});

describe('replayForm', () => {
  it('resets, snapshots, replays the template with the set and marks before the submit', async () => {
    const order: string[] = [];
    const m = new FakeMcp({
      browser_navigate: () => 'ok',
      browser_snapshot: () => mcpFixture('snapshot-signup.txt'),
      browser_fill_form: () => 'ok',
      browser_click: () => 'ok',
    });
    const formLog: McpCall[] = [];
    m.actionLog = formLog;
    const out = await replayForm(
      { url: 'http://localhost:3000/signup' },
      [fillStep, clickStep],
      realistic,
      edge({ Password: '' }),
      m,
      () => {
        order.push(`mark after ${m.calls.length} calls`);
        return Promise.resolve('M');
      },
    );
    expect(m.calls.map((c) => c.name)).toEqual([
      'browser_navigate',
      'browser_snapshot',
      'browser_fill_form',
      'browser_click',
    ]);
    expect(m.calls[0]?.args).toEqual({ url: 'http://localhost:3000/signup' });
    expect(order).toEqual(['mark after 3 calls']);
    expect(out).toMatchObject({ submitted: true, submitMark: 'M' });
    expect(out.error).toBeUndefined();
    expect(out.log).toHaveLength(4);
    // The form's own action log is restored and untouched.
    expect(m.actionLog).toBe(formLog);
    expect(formLog).toEqual([]);
  });

  it('stops at a failed value-setting call without submitting', async () => {
    const m = new FakeMcp({
      browser_navigate: () => 'ok',
      browser_snapshot: () => 'no yaml',
      browser_fill_form: () => ({
        ok: false,
        text: '### Error\nError: Cannot type text into input[type=number]',
        images: [],
      }),
      browser_click: () => 'ok',
    });
    let marked = false;
    const out = await replayForm(
      { url: 'u' },
      [fillStep, clickStep],
      realistic,
      edge({}),
      m,
      () => {
        marked = true;
        return Promise.resolve(1);
      },
    );
    expect(out.submitted).toBe(false);
    expect(out.error).toMatch(/^browser_fill_form failed: /);
    expect(m.calls.map((c) => c.name)).not.toContain('browser_click');
    expect(marked).toBe(false);
  });

  it('reports a failed submit as an error too', async () => {
    const m = new FakeMcp({
      browser_navigate: () => 'ok',
      browser_snapshot: () => 'no yaml',
      browser_fill_form: () => 'ok',
      browser_click: () => ({
        ok: false,
        text: '### Error\nError: element is disabled',
        images: [],
      }),
    });
    const out = await replayForm({ url: 'u' }, [fillStep, clickStep], realistic, edge({}), m);
    expect(out.submitted).toBe(false);
    expect(out.error).toMatch(/^submit failed/);
  });

  it('throws McpError when the form page cannot be reopened', async () => {
    const m = new FakeMcp({
      browser_navigate: () => ({ ok: false, text: 'net::ERR', images: [] }),
    });
    await expect(replayForm({ url: 'u' }, [clickStep], realistic, edge({}), m)).rejects.toThrow(
      /could not reopen/,
    );
  });
});
