import type { Page } from 'playwright';
import { shortHash } from '../core/hash.js';
import type { FlowKind, FormField, FormRecord, PageRecord } from '../core/types.js';
import { patternOf } from '../core/url.js';

/** What kind of form this looks like; decides probing priority. */
export type FormKind =
  'signup' | 'checkout' | 'login' | 'add-to-cart' | 'contact' | 'search' | 'other';

/** Probing order (AI-1): the forms most likely to hide bugs first. */
export const KIND_PRIORITY: readonly FormKind[] = [
  'signup',
  'checkout',
  'login',
  'add-to-cart',
  'contact',
  'search',
  'other',
];

/** One form as read from the page, before classification. */
export interface RawForm {
  /** `form` for a `<form>`, `group` for inputs sharing a button outside any form. */
  source: 'form' | 'group';
  fields: (FormField & { autocomplete?: string; placeholder?: string })[];
  /** Accessible name / text of the submit control, if any. */
  submit?: string;
  /** The form's `action` and the submit's `formaction`, for the denylist. */
  action?: string;
  roleSearch: boolean;
}

export interface FormCandidate {
  record: FormRecord;
  kind: FormKind;
}

export interface DetectOptions {
  denyRe: readonly RegExp[];
  /** `tests.flows`: a lone search box is only probed when `search` is listed. */
  flows: readonly FlowKind[];
}

/**
 * Read forms and orphan input groups (≥ 2 visible fields sharing a button outside any form).
 * Runs in the page and changes nothing. Labels follow the accessible-name order (aria-labelledby,
 * aria-label, `<label>`, title, placeholder), then fall back to the `name` attribute so an
 * unlabeled field (bug-zoo B07) still gets a usable label.
 *
 * The callback defines named helpers. Under tsx (esbuild `keepNames`) they are wrapped in
 * `__name(…)`, a helper that exists in Node but not in the page, so a no-op one is defined
 * first (the only thing this function leaves on the page).
 */
export function readForms(page: Page): Promise<RawForm[]> {
  return page.evaluate(() => {
    const g = globalThis as { __name?: (f: unknown) => unknown };
    g.__name ??= (f) => f;
    const FIELD = 'input, textarea, select';
    const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'file']);
    const BUTTON = 'button, input[type="submit"], input[type="button"], input[type="image"]';
    const text = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

    const visible = (el: Element) => {
      const s = getComputedStyle(el);
      return el.getClientRects().length > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const isField = (
      el: Element,
    ): el is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement =>
      el.matches(FIELD) &&
      !(el instanceof HTMLInputElement && SKIP_TYPES.has(el.type)) &&
      !(el as HTMLInputElement).disabled &&
      visible(el);

    const nameOf = (el: HTMLElement): string => {
      const by = el.getAttribute('aria-labelledby');
      if (by) {
        const t = text(
          by
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent)
            .join(' '),
        );
        if (t) return t;
      }
      const aria = text(el.getAttribute('aria-label'));
      if (aria) return aria;
      const labels = (el as HTMLInputElement).labels;
      const lab = text(labels ? [...labels].map((l) => l.textContent).join(' ') : '');
      if (lab) return lab;
      return (
        text(el.getAttribute('title')) ||
        text(el.getAttribute('placeholder')) ||
        text(el.getAttribute('name')) ||
        text(el.id)
      );
    };
    const roleOf = (el: Element): string => {
      const explicit = el.getAttribute('role');
      if (explicit) return explicit;
      if (el instanceof HTMLTextAreaElement) return 'textbox';
      if (el instanceof HTMLSelectElement)
        return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
      const t = (el as HTMLInputElement).type;
      if (t === 'checkbox' || t === 'radio') return t;
      if (t === 'number') return 'spinbutton';
      if (t === 'range') return 'slider';
      if (t === 'search') return 'searchbox';
      return 'textbox';
    };
    const field = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) => {
      const type = el instanceof HTMLInputElement ? el.type : el.tagName.toLowerCase();
      return {
        label: nameOf(el),
        role: roleOf(el),
        ...(el.getAttribute('name') && { name: el.getAttribute('name') ?? undefined }),
        required: el.required || el.getAttribute('aria-required') === 'true',
        type,
        ...(el.getAttribute('autocomplete') && {
          autocomplete: el.getAttribute('autocomplete') ?? undefined,
        }),
        ...(el.getAttribute('placeholder') && {
          placeholder: el.getAttribute('placeholder') ?? undefined,
        }),
      };
    };
    const buttonName = (b: Element) =>
      text(b.getAttribute('aria-label')) ||
      text((b as HTMLElement).innerText) ||
      text((b as HTMLInputElement).value);

    const out: {
      source: 'form' | 'group';
      fields: ReturnType<typeof field>[];
      submit?: string;
      action?: string;
      roleSearch: boolean;
    }[] = [];

    for (const form of document.querySelectorAll('form')) {
      if (!visible(form)) continue;
      const fields = [...form.querySelectorAll(FIELD)].filter(isField).map(field);
      if (fields.length === 0) continue;
      const submit = [...form.querySelectorAll(BUTTON)].find(
        (b) => visible(b) && (b.getAttribute('type') ?? 'submit') === 'submit',
      );
      const action = [form.getAttribute('action'), submit?.getAttribute('formaction')]
        .filter(Boolean)
        .join(' ');
      out.push({
        source: 'form',
        fields,
        ...(submit && { submit: buttonName(submit) }),
        ...(action && { action }),
        roleSearch:
          form.getAttribute('role') === 'search' || Boolean(form.closest('[role=search]')),
      });
    }

    // Orphan groups: fields outside forms, grouped by the nearest ancestor that has a button.
    const groups = new Map<Element, Element[]>();
    for (const el of document.querySelectorAll(FIELD)) {
      if (el.closest('form') || !isField(el)) continue;
      let box = el.parentElement;
      while (box && box !== document.body && !box.querySelector(BUTTON)) box = box.parentElement;
      if (!box || box === document.body) continue;
      groups.set(box, [...(groups.get(box) ?? []), el]);
    }
    for (const [box, els] of groups) {
      if (els.length < 2) continue;
      const button = [...box.querySelectorAll(BUTTON)].find(
        (b) => visible(b) && !b.closest('form'),
      );
      out.push({
        source: 'group',
        fields: (els as (HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)[]).map(field),
        ...(button && { submit: buttonName(button) }),
        roleSearch: Boolean(box.closest('[role=search]')),
      });
    }
    return out;
  });
}

const has = (f: RawForm, re: RegExp) =>
  f.fields.some((x) => re.test(`${x.label} ${x.name ?? ''} ${x.autocomplete ?? ''}`));

/** True for a single search box (one field, search-like). */
export function isSearch(f: RawForm): boolean {
  if (f.fields.length !== 1) return false;
  const [x] = f.fields;
  return (
    f.roleSearch ||
    x?.type === 'search' ||
    x?.role === 'searchbox' ||
    /\b(search|q|query)\b/i.test(`${x?.label ?? ''} ${x?.name ?? ''}`) ||
    /search/i.test(f.submit ?? '')
  );
}

/** Classify a form from its fields, submit text and page URL. */
export function classify(f: RawForm, url: string): FormKind {
  const path = new URL(url).pathname.toLowerCase();
  const submit = f.submit ?? '';
  const passwords = f.fields.filter((x) => x.type === 'password').length;
  if (isSearch(f)) return 'search';
  if (
    /sign ?up|register|create (an )?account|join/i.test(`${submit} ${path}`) ||
    passwords >= 2 ||
    (passwords === 1 && has(f, /new-password/))
  ) {
    return 'signup';
  }
  if (/checkout|payment|place order/i.test(`${submit} ${path}`) || has(f, /\bcard|cc-number/i)) {
    return 'checkout';
  }
  if (passwords === 1 || /log ?in|sign ?in/i.test(submit)) return 'login';
  if (/add to (cart|basket|bag)/i.test(submit) || has(f, /\b(qty|quantity)\b/i)) {
    return 'add-to-cart';
  }
  if (
    /contact|feedback|support/i.test(`${submit} ${path}`) ||
    f.fields.some((x) => x.type === 'textarea')
  ) {
    return 'contact';
  }
  return 'other';
}

/** Why a form is not probed, or null. */
export function skipReason(f: RawForm, opts: DetectOptions): string | null {
  for (const value of [f.submit, f.action]) {
    if (!value) continue;
    for (const re of opts.denyRe) {
      re.lastIndex = 0;
      if (re.test(value)) return `submit matches ${String(re)}`;
    }
  }
  if (isSearch(f) && !opts.flows.includes('search')) return 'search flow not enabled';
  return null;
}

/** `FormRecord.id`: hash of the route pattern and the sorted field labels. */
export function formId(url: string, fields: readonly FormField[]): string {
  return shortHash(
    `${patternOf(url)} ${fields
      .map((f) => f.label)
      .sort()
      .join('|')}`,
  );
}

/** The probe-able forms on a loaded page, as FormRecords with their kind. */
export async function detectForms(
  page: Page,
  record: Pick<PageRecord, 'id' | 'url'>,
  opts: DetectOptions,
  onSkip?: (reason: string, f: RawForm) => void,
): Promise<FormCandidate[]> {
  const out: FormCandidate[] = [];
  for (const raw of await readForms(page)) {
    const reason = skipReason(raw, opts);
    if (reason) {
      onSkip?.(reason, raw);
      continue;
    }
    const fields: FormField[] = raw.fields.map((f) => ({
      label: f.label,
      role: f.role,
      ...(f.name !== undefined && { name: f.name }),
      required: f.required,
      ...(f.type !== undefined && { type: f.type }),
    }));
    out.push({
      kind: classify(raw, record.url),
      record: {
        id: formId(record.url, fields),
        pageId: record.id,
        url: record.url,
        fields,
        actionLog: [],
        results: [],
      },
    });
  }
  return out;
}

/**
 * Collects forms across the crawl, deduped by id (first page wins), and picks the ones to probe:
 * by kind priority, then discovery order, capped at `forms.maxForms`.
 */
export class FormQueue {
  private readonly seen = new Map<string, FormCandidate & { order: number }>();

  /** Add candidates; returns how many were new. */
  add(candidates: readonly FormCandidate[]): number {
    let added = 0;
    for (const c of candidates) {
      if (this.seen.has(c.record.id)) continue;
      this.seen.set(c.record.id, { ...c, order: this.seen.size });
      added += 1;
    }
    return added;
  }

  get size(): number {
    return this.seen.size;
  }

  /** The forms to probe, highest priority first. */
  selected(maxForms: number): FormCandidate[] {
    const rank = (k: FormKind) => KIND_PRIORITY.indexOf(k);
    return [...this.seen.values()]
      .sort((a, b) => rank(a.kind) - rank(b.kind) || a.order - b.order)
      .slice(0, maxForms)
      .map(({ record, kind }) => ({ record, kind }));
  }
}
