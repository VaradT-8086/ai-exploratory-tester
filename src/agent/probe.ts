import type { Budget } from '../core/budget.js';
import { BudgetExceeded, LlmError, McpError } from '../core/errors.js';
import type { Logger } from '../core/logger.js';
import type { Finding, FormRecord, FormResult, InputSet } from '../core/types.js';
import { pathOf, type ScopeRules } from '../core/url.js';
import type { Llm } from '../llm/index.js';
import { actForm } from './act.js';
import { collectEvidence, markBefore, screenshotTo, type Evidence, type Mark } from './evidence.js';
import { judgeResult, toFinding } from './judge.js';
import type { AgentMcp } from './mcp.js';
import { anchorsOf, planForm } from './plan.js';
import { replayForm } from './replay.js';

/** The part of the run store probing writes to. */
export interface ProbeStore {
  readonly forms: readonly FormRecord[];
  updateForm(id: string, patch: Partial<FormRecord>): void;
  addIssues(pageId: string, findings: readonly Finding[]): string[];
}

export interface ProbeConfig {
  maxFormSets: number;
  maxAgentSteps: number;
  temperature: number;
  scope: ScopeRules;
  denyRe: readonly RegExp[];
  /** Report dir, for screenshots. */
  outDir: string;
}

/** Why probing stopped before the last form, if it did. */
export type ProbeStop = 'max-llm-calls' | 'max-time' | 'interrupted' | 'quota' | 'mcp';

export interface ProbeSummary {
  probed: number;
  unexpected: number;
  errors: number;
  stop?: ProbeStop;
}

const NO_EVIDENCE: Evidence = { consoleErrors: [], failedRequests: [] };

/** An `llm-error` issue: the AI layer failed for a form (or for the rest of the run). */
export function llmErrorFinding(form: FormRecord | undefined, message: string): Finding {
  return {
    type: 'llm-error',
    title: form ? `Form probing failed: ${pathOf(form.url)}` : 'Form probing stopped',
    message,
    evidence: { ...(form && { form: form.id, url: form.url }), error: message },
  };
}

/**
 * The per-form pipeline (M-10): plan → act with the realistic set → evidence → judge, then each
 * edge set: replay (no LLM) → evidence → judge. Unexpected results become `form-unexpected`
 * issues; failures of the AI layer become `llm-error` issues. A failed form never stops the run;
 * the call budget, the time budget, Ctrl-C, a daily quota or a dead MCP server stop probing.
 */
export async function probeForms(
  store: ProbeStore,
  mcp: AgentMcp,
  llm: Llm,
  cfg: ProbeConfig,
  budget: Budget,
  log: Pick<Logger, 'info' | 'warn' | 'debug'>,
  signal?: AbortSignal,
): Promise<ProbeSummary> {
  const summary: ProbeSummary = { probed: 0, unexpected: 0, errors: 0 };
  const forms = [...store.forms];
  for (const [fi, form] of forms.entries()) {
    if (signal?.aborted) {
      summary.stop = 'interrupted';
      break;
    }
    if (budget.exhausted() === 'max-time') {
      summary.stop = 'max-time';
      break;
    }
    const where = pathOf(form.url);
    const actionLog: McpCall[] = [];
    const results: FormResult[] = [];
    const findings: Finding[] = [];
    let purpose: string | undefined;
    mcp.actionLog = actionLog;
    let llmFailure: string | undefined;

    const judge = async (set: InputSet, ev: Evidence) => {
      try {
        const v = await judgeResult(form, purpose ?? where, set, ev, llm.judge, {
          temperature: cfg.temperature,
        });
        if (v.downgraded) log.info(`judge: "${set.name}" on ${where} downgraded (${v.downgraded})`);
        results.push(v.result);
        if (v.result.verdict === 'unexpected') {
          const shot = await screenshotTo(mcp, cfg.outDir, `form-${form.id}-${results.length}`);
          findings.push(toFinding(purpose ?? where, set, v.result, shot));
          log.info(`form ${where}: "${set.name}" → ${v.result.category} (unexpected)`);
        }
      } catch (err) {
        if (!(err instanceof LlmError) || err.dailyQuota) throw err;
        llmFailure ??= err.message;
        results.push({ set: set.name, verdict: 'error', reason: err.message, evidence: ev });
      }
    };

    try {
      log.info(`form ${fi + 1}/${forms.length}: ${where} (${form.fields.length} fields)`);
      const { plan, snapshot, yaml } = await planForm(form, mcp, llm.main, cfg);
      purpose = plan.purpose;
      store.updateForm(form.id, { purpose, plan });
      const [realistic, ...edges] = plan.sets;
      if (!realistic) throw new LlmError('plan has no realistic set');

      const act = await actForm<Mark>(form, realistic, mcp, llm.main, {
        maxAgentSteps: cfg.maxAgentSteps,
        scope: cfg.scope,
        denyRe: cfg.denyRe,
        snapshot,
        yaml,
        mark: () => markBefore(mcp),
      });
      log.debug(`act ${where}: ${act.stop} after ${act.steps} steps: ${act.done}`);
      if (!act.submitMark || act.template.length === 0) {
        const reason = `the agent did not submit the form (${act.stop}: ${act.done})`;
        results.push({ set: realistic.name, verdict: 'error', reason, evidence: NO_EVIDENCE });
        llmFailure ??= reason;
      } else {
        await judge(
          realistic,
          await collectEvidence(mcp, act.submitMark, {
            anchors: anchorsOf(form),
            allowedDomains: cfg.scope.allowedDomains,
          }),
        );
        for (const set of edges) {
          if (signal?.aborted || budget.exhausted() === 'max-time') break;
          const r = await replayForm(form, act.template, realistic, set, mcp, () =>
            markBefore(mcp),
          );
          if (!r.submitted || !r.submitMark) {
            results.push({
              set: set.name,
              verdict: 'error',
              reason: `replay stopped: ${r.error ?? 'not submitted'}`,
              evidence: NO_EVIDENCE,
            });
            continue;
          }
          await judge(
            set,
            await collectEvidence(mcp, r.submitMark, {
              anchors: anchorsOf(form),
              allowedDomains: cfg.scope.allowedDomains,
            }),
          );
        }
      }
      summary.probed += 1;
    } catch (err) {
      const e = err as Error;
      if (err instanceof BudgetExceeded) {
        summary.stop = err.reason === 'max-time' ? 'max-time' : 'max-llm-calls';
        log.warn(`form probing stopped: ${e.message}`);
      } else if (err instanceof LlmError && err.dailyQuota) {
        summary.stop = 'quota';
        store.addIssues(form.pageId, [
          llmErrorFinding(undefined, `LLM daily quota exhausted: ${e.message}`),
        ]);
        log.warn(`form probing stopped: the LLM's daily quota is exhausted`);
      } else if (err instanceof McpError && /crashed twice|closed|not running/.test(e.message)) {
        summary.stop = 'mcp';
        const rest = forms.slice(fi);
        for (const f of rest)
          store.addIssues(f.pageId, [llmErrorFinding(f, `MCP unavailable: ${e.message}`)]);
        summary.errors += rest.length;
        log.warn(`form probing stopped: ${e.message}`);
      } else {
        llmFailure ??= e.message;
        log.warn(`form ${where}: ${e.message}`);
      }
    } finally {
      mcp.actionLog = undefined;
      store.updateForm(form.id, { ...(purpose && { purpose }), actionLog, results });
      if (llmFailure && summary.stop !== 'mcp') {
        findings.push(llmErrorFinding(form, llmFailure));
        summary.errors += 1;
      }
      if (findings.length) store.addIssues(form.pageId, findings);
      summary.unexpected += findings.filter((f) => f.type === 'form-unexpected').length;
    }
    if (summary.stop) break;
  }
  return summary;
}

type McpCall = FormRecord['actionLog'][number];
