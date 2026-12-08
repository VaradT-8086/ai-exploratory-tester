import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { detectForms, readForms } from '../../src/agent/forms.js';
import { startSite, type Site } from '../helpers/site.js';

const DIR = path.resolve(import.meta.dirname, '../fixtures/forms-site');
const DENY = ['delete', 'remove', 'log ?out'].map((s) => new RegExp(s, 'i'));

let site: Site;
let browser: Browser;
let page: Page;

beforeAll(async () => {
  site = await startSite(DIR);
  browser = await chromium.launch();
  page = await browser.newPage();
  await page.goto(site.url, { waitUntil: 'load' });
});

afterAll(async () => {
  await browser?.close();
  await site?.stop();
});

describe('readForms (real Chromium)', () => {
  it('reads forms and orphan groups with labels, roles, names, required and types', async () => {
    const forms = await readForms(page);
    expect(forms.map((f) => [f.source, f.submit])).toEqual([
      ['form', 'Create account'],
      ['form', 'Send'],
      ['form', 'Go'],
      ['form', 'Delete my account'],
      ['group', 'Subscribe'],
    ]);
    // Hidden inputs, display:none fields and the hidden form are left out.
    expect(forms[0]?.fields).toEqual([
      { label: 'Full name', role: 'textbox', name: 'fullName', required: true, type: 'text' },
      {
        label: 'Email',
        role: 'textbox',
        name: 'email',
        required: true,
        type: 'email',
      },
      { label: 'Password', role: 'textbox', name: 'password', required: true, type: 'password' },
      {
        label: 'Repeat password',
        role: 'textbox',
        name: 'password2',
        required: false,
        type: 'password',
      },
      { label: 'Plan', role: 'combobox', name: 'plan', required: false, type: 'select' },
      {
        label: 'I accept the terms',
        role: 'checkbox',
        name: 'terms',
        required: true,
        type: 'checkbox',
      },
    ]);
    expect(forms[1]?.fields.map((f) => f.label)).toEqual(['Your name', 'you@example.com', 'body']);
    expect(forms[2]?.roleSearch).toBe(true);
    expect(forms[3]?.action).toBe('/account/delete');
    expect(forms[4]?.fields.map((f) => f.label)).toEqual(['Newsletter email', 'First name']);
  });

  it('detectForms skips denylisted forms and keeps search when the flow is on', async () => {
    const skipped: string[] = [];
    const found = await detectForms(
      page,
      { id: 'p1', url: site.url },
      { denyRe: DENY, flows: ['search', 'signup'] },
      (reason, f) => skipped.push(`${f.submit}: ${reason}`),
    );
    expect(found.map((f) => f.kind)).toEqual(['signup', 'contact', 'search', 'other']);
    expect(skipped).toEqual(['Delete my account: submit matches /delete/i']);
    expect(new Set(found.map((f) => f.record.id)).size).toBe(4);
    expect(found[0]?.record).toMatchObject({
      pageId: 'p1',
      url: site.url,
      actionLog: [],
      results: [],
    });

    const noSearch = await detectForms(
      page,
      { id: 'p1', url: site.url },
      { denyRe: DENY, flows: [] },
    );
    expect(noSearch.map((f) => f.kind)).toEqual(['signup', 'contact', 'other']);
  });
});
