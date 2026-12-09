import type { Flow, FlowKind, FormRecord, PageRecord } from '../core/types.js';

/** Tie-break order between flow kinds with the same score (the probing priority). */
export const FLOW_PRIORITY: readonly FlowKind[] = [
  'signup',
  'checkout',
  'login',
  'add-to-cart',
  'search',
];

/** Signal weights (M-11): URL keyword, field set, the plan's own classification. */
export const SCORE = { url: 2, fields: 3, plan: 2 } as const;
/** The lowest score that labels a form. URL + plan alone (4) is enough; either alone is not. */
export const MIN_SCORE = 3;

const URL_KEYWORDS: Record<FlowKind, RegExp> = {
  signup: /sign-?up|register/,
  login: /log-?in|sign-?in/,
  search: /search/,
  'add-to-cart': /cart|basket/,
  checkout: /checkout/,
};

type Field = FormRecord['fields'][number];
const text = (f: Field) => `${f.label} ${f.name ?? ''}`.toLowerCase();
const isPassword = (f: Field) => f.type === 'password' || /password|passwort/.test(text(f));
const isEmail = (f: Field) => f.type === 'email' || /e-?mail|user ?name|login/.test(text(f));

/** The recorded submit line of the realistic session, e.g. `getByRole('button', { name: 'Add to cart' })`. */
function submitText(form: FormRecord): string {
  return form.actionLog
    .filter((c) => c.ok && c.tool === 'browser_click')
    .flatMap((c) => [...(c.code ?? []), typeof c.args.element === 'string' ? c.args.element : ''])
    .join(' ')
    .toLowerCase();
}

/** True when the form's fields (and recorded submit) look like this flow. */
export function fieldsMatch(kind: FlowKind, form: FormRecord): boolean {
  const fields = form.fields;
  const passwords = fields.filter(isPassword).length;
  const email = fields.some(isEmail);
  switch (kind) {
    case 'signup':
      return email && (passwords >= 2 || fields.some((f) => /confirm|repeat/.test(text(f))));
    case 'login':
      return email && passwords === 1;
    case 'add-to-cart':
      return (
        fields.some((f) => /\b(qty|quantity)\b/.test(text(f))) ||
        /add to (cart|basket|bag)/.test(submitText(form))
      );
    case 'checkout':
      return (
        fields.some((f) => /address|street/.test(text(f))) &&
        fields.some((f) => /card|payment|cc-/.test(text(f)))
      );
    case 'search': {
      if (fields.length !== 1) return false;
      const [f] = fields;
      return (
        f !== undefined &&
        (f.role === 'searchbox' || f.type === 'search' || /search|query|\bq\b/.test(text(f)))
      );
    }
  }
}

/** Path, query and hash route of a form URL, lower-cased, for the keyword signal. */
function where(url: string): string {
  const u = new URL(url);
  return `${u.pathname}${u.search}${u.hash}`.toLowerCase();
}

/** The score of one form for one flow kind. */
export function scoreFlow(kind: FlowKind, form: FormRecord): number {
  return (
    (URL_KEYWORDS[kind].test(where(form.url)) ? SCORE.url : 0) +
    (fieldsMatch(kind, form) ? SCORE.fields : 0) +
    (form.plan?.flow === kind ? SCORE.plan : 0)
  );
}

/** A form's flow: the highest score ≥ MIN_SCORE among the enabled kinds, ties by priority. */
export function labelForm(
  form: FormRecord,
  kinds: readonly FlowKind[] = FLOW_PRIORITY,
): { kind: FlowKind; score: number } | undefined {
  let best: { kind: FlowKind; score: number } | undefined;
  for (const kind of FLOW_PRIORITY) {
    if (!kinds.includes(kind)) continue;
    const score = scoreFlow(kind, form);
    if (score >= MIN_SCORE && (!best || score > best.score)) best = { kind, score };
  }
  return best;
}

/** True when `ancestorId` is on the `parentId` chain of `pageId`. */
function isAncestor(pages: ReadonlyMap<string, PageRecord>, ancestorId: string, pageId: string) {
  const seen = new Set<string>();
  let p = pages.get(pageId)?.parentId;
  while (p !== undefined && !seen.has(p)) {
    if (p === ancestorId) return true;
    seen.add(p);
    p = pages.get(p)?.parentId;
  }
  return false;
}

/**
 * GEN-1: label probed forms with flows. Each form belongs to at most one flow, and each kind
 * keeps its best form (highest score, then earliest visited). Checkout chains: when an
 * add-to-cart form is labelled too, the checkout flow is add-to-cart → checkout (journey order),
 * preferring an add-to-cart form whose page is an ancestor of the checkout page, and that form
 * gets no flow of its own. `pages` is in visit order.
 */
export function labelFlows(
  forms: readonly FormRecord[],
  pages: readonly PageRecord[],
  kinds: readonly FlowKind[] = FLOW_PRIORITY,
): Flow[] {
  const visit = new Map(pages.map((p, i) => [p.id, i]));
  const byId = new Map(pages.map((p) => [p.id, p]));
  const order = (f: FormRecord) => visit.get(f.pageId) ?? Number.MAX_SAFE_INTEGER;

  const labelled = forms
    .map((form, i) => ({ form, i, label: labelForm(form, kinds) }))
    .filter((x): x is typeof x & { label: NonNullable<typeof x.label> } => !!x.label);
  const candidates = (kind: FlowKind) =>
    labelled
      .filter((x) => x.label.kind === kind)
      .sort((a, b) => b.label.score - a.label.score || order(a.form) - order(b.form) || a.i - b.i);

  const best = new Map<FlowKind, FormRecord>();
  for (const kind of FLOW_PRIORITY) {
    const top = candidates(kind)[0];
    if (top) best.set(kind, top.form);
  }

  const checkout = best.get('checkout');
  const carts = candidates('add-to-cart').map((x) => x.form);
  if (checkout && carts.length > 0) {
    const cart = carts.find((c) => isAncestor(byId, c.pageId, checkout.pageId)) ?? carts[0];
    if (cart) {
      best.delete('add-to-cart');
      return build(best, [cart, checkout]);
    }
  }
  return build(best);
}

function build(best: ReadonlyMap<FlowKind, FormRecord>, checkoutChain?: FormRecord[]): Flow[] {
  const flows: Flow[] = [];
  for (const kind of FLOW_PRIORITY) {
    const form = best.get(kind);
    if (!form) continue;
    const chain = kind === 'checkout' && checkoutChain ? checkoutChain : [form];
    flows.push({
      kind,
      formIds: chain.map((f) => f.id),
      startUrl: chain[0]?.url ?? form.url,
      verified: false,
    });
  }
  return flows;
}
