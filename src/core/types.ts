// Core contract between all modules (WORKFLOW.md section 6). Types only, no runtime code.
// Changing anything here must be recorded in PROGRESS.md.

export type IssueType =
  | 'broken-link'
  | 'http-error'
  | 'api-failure'
  | 'console-error'
  | 'page-exception'
  | 'slow-page'
  | 'a11y'
  | 'form-unexpected'
  | 'llm-error';

export type Severity = 'critical' | 'major' | 'minor';

export type ReachKind = 'start' | 'link' | 'button' | 'menu' | 'tab' | 'spa';

export interface PageRecord {
  id: string;
  url: string; // normalised
  pattern: string; // e.g. /products/:id
  title: string;
  depth: number;
  parentId?: string;
  reachedBy: { kind: ReachKind; label: string };
  status: number;
  loadMs: number;
  formIds: string[];
  issueIds: string[];
  screenshot?: string; // relative to report dir
  trace?: string;
}

export interface Issue {
  id: string;
  type: IssueType;
  severity: Severity;
  pageId: string;
  title: string; // short, human readable
  message: string;
  evidence: Record<string, unknown>; // status, method, url, stack, axe rule, llm reason...
  fingerprint: string; // used for grouping (CHK-7)
  occurrences: number;
  pageIds: string[]; // all pages where the grouped issue occurs
  screenshot?: string;
  trace?: string;
  bugHint?: string; // optional: rule id / url pattern, used by score script
}

/**
 * What a check reports, before grouping. The store turns it into an `Issue` (severity,
 * fingerprint, id, occurrences, pageIds), so checks don't depend on the store's tables.
 */
export interface Finding {
  type: IssueType;
  title: string;
  message: string;
  evidence: Record<string, unknown>;
  screenshot?: string;
  trace?: string;
}

export interface FormField {
  label: string;
  role: string;
  name?: string;
  required: boolean;
  type?: string;
}

export interface FormRecord {
  id: string; // hash of page pattern + sorted field labels
  pageId: string;
  url: string;
  purpose?: string; // from plan step
  fields: FormField[];
  plan?: FormPlan;
  actionLog: McpCall[];
  results: FormResult[];
}

export interface InputSet {
  name: string;
  kind: 'realistic' | 'edge';
  values: Record<string, string>;
}
export interface FormPlan {
  purpose: string;
  flow?: FlowKind;
  sets: InputSet[];
}

export interface McpCall {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  summary: string;
  ms: number;
  /**
   * The Playwright code lines the server ran for this call (`await page.getByRole(…).fill(…);`).
   * Replay takes its locators from here; codegen (M5) can too. Additive to section 6.
   */
  code?: string[];
}

export interface FormResult {
  set: string;
  verdict: 'expected' | 'unexpected' | 'error';
  reason: string;
  /** Judge category (`crash`, `accepted-invalid`, …). Additive to section 6. */
  category?: string;
  /** The evidence the verdict cites. Additive to section 6. */
  evidenceQuote?: string;
  evidence: {
    status?: number;
    url?: string;
    /** Every request since the submit (`[POST] …/api/x => [201] Created`). Additive. */
    requests?: string[];
    consoleErrors: string[];
    failedRequests: string[];
    snapshotExcerpt?: string;
  };
}

export type FlowKind = 'signup' | 'login' | 'search' | 'add-to-cart' | 'checkout';

/** One generated test of a flow and what verification made of it. Additive to section 6. */
export interface FlowTest {
  name: string;
  /** Passed verification (kept in the spec). A dropped test has `ok: false` and its error. */
  ok: boolean;
  /** Built by a generator rule ("only <field> empty"), not from a probed input set. */
  derived?: boolean;
  /** The input set's name and values for the form under test (regression-proof mapping). */
  set?: string;
  values?: Record<string, string>;
  /** Path of the form under test (a chained flow has several forms). */
  form?: string;
  error?: string;
}

export interface Flow {
  kind: FlowKind;
  formIds: string[];
  startUrl: string;
  testFile?: string;
  verified: boolean;
  failReason?: string;
  /** Every generated test, kept or dropped. Additive to section 6. */
  tests?: FlowTest[];
  /** Input sets that got no test, with the reason. Additive. */
  notes?: string[];
  /** The generated code when the spec was not verified (shown in the report only). Additive. */
  code?: string;
}

export interface LlmUsage {
  calls: number;
  cacheHits: number;
  inputTokens: number;
  outputTokens: number;
  estCostUsd: number;
}

export interface RunResult {
  version: 1;
  startedAt: string;
  finishedAt: string;
  baseURL: string;
  configSummary: Record<string, unknown>; // no secrets
  pages: PageRecord[];
  issues: Issue[];
  forms: FormRecord[];
  flows: Flow[];
  llm: LlmUsage;
  stopReason: 'done' | 'max-pages' | 'max-time' | 'max-llm-calls' | 'interrupted';
  /** Requests the browser was not allowed to make (local-only scopes); never issues. */
  blocked?: BlockedRequest[];
}

/** A request to a host outside a local-only scope, stopped by the browser's host rule. */
export interface BlockedRequest {
  /** The page being visited when it happened. */
  pageId: string;
  /** The blocked URL (a redirect target, a sub-resource, a fetch). */
  url: string;
  resourceType: string;
  /** Always "blocked by scope". */
  reason: string;
}
