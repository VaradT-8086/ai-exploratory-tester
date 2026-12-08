import { describe, expect, it } from 'vitest';
import { finalisePlan, planForm } from '../../../src/agent/plan.js';
import { loadPrompt } from '../../../src/agent/prompts.js';
import { PlanSchema, providerSchema } from '../../../src/agent/schemas.js';
import { LlmError, McpError } from '../../../src/core/errors.js';
import type { FormRecord } from '../../../src/core/types.js';
import { FakeProvider } from '../../../src/llm/fake.js';
import { FakeMcp, mcpFixture } from '../../helpers/fake-mcp.js';

const signupForm: FormRecord = {
  id: 'f1',
  pageId: 'p1',
  url: 'http://localhost:3000/signup',
  fields: [
    { label: 'Name', role: 'textbox', name: 'name', required: true },
    { label: 'Email', role: 'textbox', name: 'email', required: true, type: 'email' },
    { label: 'Password', role: 'textbox', name: 'password', required: true, type: 'password' },
    { label: 'Confirm password', role: 'textbox', name: 'confirm', required: true },
  ],
  actionLog: [],
  results: [],
};

const realistic = {
  name: 'valid signup',
  kind: 'realistic' as const,
  values: {
    Name: 'Ada Lovelace',
    Email: 'ada@example.com',
    Password: 'correct-horse-42',
    'Confirm password': 'correct-horse-42',
  },
};
const reply = (sets: unknown[], extra: Record<string, unknown> = {}) => ({
  text: JSON.stringify({ purpose: 'Create an account', flow: 'signup', sets, ...extra }),
  usage: { input: 10, output: 5 },
});

const mcp = () =>
  new FakeMcp({
    browser_navigate: () => '### Ran Playwright code',
    browser_snapshot: () => mcpFixture('snapshot-signup.txt'),
  });
const OPTS = { maxFormSets: 4, temperature: 0 };

describe('planForm', () => {
  it('navigates, snapshots and sends plan.v1 with the trimmed form region', async () => {
    const llm = new FakeProvider().enqueue(
      'plan',
      reply([realistic, { name: 'empty password', kind: 'edge', values: { Password: '' } }]),
    );
    const m = mcp();
    const { plan, snapshot } = await planForm(signupForm, m, llm, OPTS);

    expect(m.calls.map((c) => c.name)).toEqual(['browser_navigate', 'browser_snapshot']);
    expect(m.calls[0]?.args).toEqual({ url: signupForm.url });
    const req = llm.calls[0];
    expect(req).toMatchObject({ purpose: 'plan', promptVersion: 'plan.v1', temperature: 0 });
    expect(req?.system).toBe(loadPrompt('plan.v1'));
    expect(req?.tools).toBeUndefined();
    expect(JSON.stringify(req?.jsonSchema)).not.toMatch(/\$schema|propertyNames/);
    const user = req?.messages[0];
    expect(user?.role).toBe('user');
    const content = user && 'content' in user ? user.content : '';
    expect(content).toContain('Page URL: http://localhost:3000/signup');
    expect(content).toContain('- "Email" (textbox, required, type=email)');
    expect(content).toContain('Edge-case sets wanted: up to 3');
    expect(content).toContain('textbox "Confirm password"');
    expect(snapshot).toContain('button "Sign up"');
    expect(plan.purpose).toBe('Create an account');
    expect(plan.flow).toBe('signup');
    expect(plan.sets.map((s) => s.name)).toEqual(['valid signup', 'empty password']);
  });

  it('builds byte-identical requests for identical pages (warm cache)', async () => {
    const a = new FakeProvider().enqueue('plan', reply([realistic]));
    const b = new FakeProvider().enqueue('plan', reply([realistic]));
    await planForm(signupForm, mcp(), a, OPTS);
    await planForm(signupForm, mcp(), b, OPTS);
    expect(JSON.stringify(a.calls)).toBe(JSON.stringify(b.calls));
  });

  it('retries an invalid reply once, with the reason, then succeeds', async () => {
    const llm = new FakeProvider()
      .enqueue('plan', { text: 'Sure! Here is a plan', usage: { input: 1, output: 1 } })
      .enqueue('plan', reply([realistic]));
    const { plan } = await planForm(signupForm, mcp(), llm, OPTS);
    expect(plan.sets).toHaveLength(1);
    expect(llm.calls).toHaveLength(2);
    const retry = llm.calls[1]?.messages ?? [];
    expect(retry).toHaveLength(3);
    expect(retry[1]).toEqual({ role: 'assistant', content: 'Sure! Here is a plan' });
    expect(retry[2] && 'content' in retry[2] ? retry[2].content : '').toMatch(
      /invalid: the reply is not valid JSON/,
    );
  });

  it('treats a plan without a realistic set as invalid, and gives up after one retry', async () => {
    const edgeOnly = reply([{ name: 'x', kind: 'edge', values: {} }]);
    const llm = new FakeProvider().enqueue('plan', edgeOnly).enqueue('plan', edgeOnly);
    await expect(planForm(signupForm, mcp(), llm, OPTS)).rejects.toThrow(LlmError);
    expect(llm.calls).toHaveLength(2);
    expect(llm.pending('plan')).toBe(0);
  });

  it('rejects schema violations (unknown flow) and accepts a fenced JSON reply', async () => {
    const llm = new FakeProvider()
      .enqueue('plan', reply([realistic], { flow: 'newsletter' }))
      .enqueue('plan', {
        text: '```json\n' + reply([realistic]).text + '\n```',
        usage: { input: 1, output: 1 },
      });
    await planForm(signupForm, mcp(), llm, OPTS);
    const msg = llm.calls[1]?.messages[2];
    expect(msg && 'content' in msg ? msg.content : '').toMatch(/flow/);
  });

  it('throws McpError when the page cannot be opened', async () => {
    const m = new FakeMcp({
      browser_navigate: () => ({ ok: false, text: '### Error\nnet::ERR', images: [] }),
    });
    await expect(planForm(signupForm, m, new FakeProvider(), OPTS)).rejects.toThrow(McpError);
  });
});

describe('finalisePlan', () => {
  it('puts the first realistic set first, drops extra realistic sets and caps the edges', () => {
    const plan = finalisePlan(
      {
        purpose: ' Create an account ',
        flow: null,
        sets: [
          { name: 'e1', kind: 'edge', values: {} },
          realistic,
          { name: 'second realistic', kind: 'realistic', values: {} },
          { name: 'e2', kind: 'edge', values: {} },
          { name: 'e3', kind: 'edge', values: {} },
        ],
      },
      3,
    );
    expect(plan.purpose).toBe('Create an account');
    expect(plan.flow).toBeUndefined();
    expect(plan.sets.map((s) => [s.name, s.kind])).toEqual([
      ['valid signup', 'realistic'],
      ['e1', 'edge'],
      ['e2', 'edge'],
    ]);
  });

  it('maps edge keys to the realistic keys and makes set names unique', () => {
    const plan = finalisePlan(
      {
        purpose: 'p',
        flow: 'signup',
        sets: [
          realistic,
          { name: 'long', kind: 'edge', values: { name: 'x'.repeat(300) } },
          { name: 'Long', kind: 'edge', values: { ' confirm  PASSWORD ': '' } },
        ],
      },
      7,
    );
    expect(plan.sets.map((s) => s.name)).toEqual(['valid signup', 'long', 'Long 2']);
    expect(Object.keys(plan.sets[1]?.values ?? {})).toContain('Name');
    expect(plan.sets[2]?.values['Confirm password']).toBe('');
  });

  it('gives each later set its own +n email, including sets that leave the email out', () => {
    const plan = finalisePlan(
      {
        purpose: 'p',
        flow: 'signup',
        sets: [
          realistic,
          { name: 'empty password', kind: 'edge', values: { Password: '' } },
          { name: 'same email', kind: 'edge', values: { Email: 'ADA@example.com' } },
          { name: 'bad email', kind: 'edge', values: { Email: 'not-an-email' } },
          { name: 'empty email', kind: 'edge', values: { Email: '' } },
        ],
      },
      7,
    );
    expect(plan.sets.map((s) => s.values.Email)).toEqual([
      'ada@example.com',
      'ada+1@example.com',
      'ada+2@example.com',
      'not-an-email',
      '',
    ]);
    // Non-email values are untouched.
    expect(plan.sets[1]?.values.Password).toBe('');
    expect(plan.sets[1]?.values.Name).toBeUndefined();
  });
});

describe('PlanSchema for providers', () => {
  it('keeps the shape and drops keywords the providers may refuse', () => {
    const s = providerSchema(PlanSchema) as { properties: Record<string, unknown> };
    expect(Object.keys(s.properties)).toEqual(['purpose', 'flow', 'sets']);
    expect(JSON.stringify(s)).toContain('"additionalProperties":{"type":"string"}');
  });
});
