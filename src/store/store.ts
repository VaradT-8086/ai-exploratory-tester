import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  Finding,
  Flow,
  FormRecord,
  Issue,
  LlmUsage,
  PageRecord,
  RunResult,
} from '../core/types.js';
import { fingerprint, issueId } from './group.js';
import { SEVERITY_RANK, severityOf, worse } from './severity.js';

/** Run facts the store doesn't track itself. */
export interface ResultMeta {
  startedAt: string;
  finishedAt: string;
  baseURL: string;
  configSummary: Record<string, unknown>;
  stopReason: RunResult['stopReason'];
  llm?: LlmUsage;
}

const NO_LLM: LlmUsage = { calls: 0, cacheHits: 0, inputTokens: 0, outputTokens: 0, estCostUsd: 0 };

/** Report order: severity (critical first), then occurrences (most first), title, id. */
export function compareIssues(a: Issue, b: Issue): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    b.occurrences - a.occurrences ||
    (a.title < b.title ? -1 : a.title > b.title ? 1 : 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** The in-memory source of truth of a run (M-07). Groups issues as they arrive (CHK-7). */
export class RunStore {
  private readonly pageList: PageRecord[] = [];
  private readonly issueList: Issue[] = [];
  private readonly byFingerprint = new Map<string, Issue>();
  private readonly formList: FormRecord[] = [];
  private readonly flowList: Flow[] = [];

  /** Add a visited page (call in visit order). */
  addPage(p: PageRecord): void {
    this.pageList.push(p);
  }

  /**
   * Add a page's findings. A finding whose fingerprint is already known merges into that issue:
   * `occurrences` + 1, the page joins `pageIds`, the first screenshot and trace are kept, and the
   * severity becomes the worse of the two. Returns the ids of the issues touched, without repeats.
   */
  addIssues(pageId: string, findings: readonly Finding[]): string[] {
    const ids: string[] = [];
    for (const f of findings) {
      const fp = fingerprint(f);
      const severity = severityOf(f);
      let issue = this.byFingerprint.get(fp);
      if (issue) {
        issue.occurrences += 1;
        if (!issue.pageIds.includes(pageId)) issue.pageIds.push(pageId);
        issue.severity = worse(issue.severity, severity);
        if (issue.screenshot === undefined && f.screenshot !== undefined) {
          issue.screenshot = f.screenshot;
        }
        if (issue.trace === undefined && f.trace !== undefined) issue.trace = f.trace;
      } else {
        issue = {
          id: issueId(f.type, pageId, fp),
          type: f.type,
          severity,
          pageId,
          title: f.title,
          message: f.message,
          evidence: structuredClone(f.evidence),
          fingerprint: fp,
          occurrences: 1,
          pageIds: [pageId],
          ...(f.screenshot !== undefined && { screenshot: f.screenshot }),
          ...(f.trace !== undefined && { trace: f.trace }),
        };
        this.byFingerprint.set(fp, issue);
        this.issueList.push(issue);
      }
      if (!ids.includes(issue.id)) ids.push(issue.id);
    }
    return ids;
  }

  /** Add a form; false if one with the same id is already stored. */
  addForm(f: FormRecord): boolean {
    if (this.formList.some((x) => x.id === f.id)) return false;
    this.formList.push(f);
    return true;
  }

  /** Patch a stored form (no-op for an unknown id). */
  updateForm(id: string, patch: Partial<FormRecord>): void {
    const f = this.formList.find((x) => x.id === id);
    if (f) Object.assign(f, patch, { id });
  }

  /** Add a generated flow. */
  addFlow(f: Flow): void {
    this.flowList.push(f);
  }

  get pages(): readonly PageRecord[] {
    return this.pageList;
  }
  get forms(): readonly FormRecord[] {
    return this.formList;
  }
  get issues(): readonly Issue[] {
    return this.issueList;
  }

  /**
   * The run as `results.json` (REP-3): pages in visit order with `issueIds` recomputed from the
   * grouped issues (in report order), issues sorted worst first.
   */
  toResult(meta: ResultMeta): RunResult {
    const issues = this.issueList.map((i) => structuredClone(i)).sort(compareIssues);
    const pages = this.pageList.map((p) => ({
      ...p,
      issueIds: issues.filter((i) => i.pageIds.includes(p.id)).map((i) => i.id),
    }));
    return {
      version: 1,
      startedAt: meta.startedAt,
      finishedAt: meta.finishedAt,
      baseURL: meta.baseURL,
      configSummary: meta.configSummary,
      pages,
      issues,
      forms: this.formList.map((f) => structuredClone(f)),
      flows: this.flowList.map((f) => structuredClone(f)),
      llm: meta.llm ?? NO_LLM,
      stopReason: meta.stopReason,
    };
  }
}

/** Write `results.json` (2-space JSON) into `outDir`; returns its path. */
export async function writeResults(r: RunResult, outDir: string): Promise<string> {
  await mkdir(outDir, { recursive: true });
  const file = path.join(outDir, 'results.json');
  await writeFile(file, `${JSON.stringify(r, null, 2)}\n`, 'utf8');
  return file;
}
