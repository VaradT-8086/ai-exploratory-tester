import { LlmError } from '../core/errors.js';
import type { Finding, FormRecord, FormResult, InputSet } from '../core/types.js';
import type { LlmProvider, Msg } from '../llm/provider.js';
import type { Evidence } from './evidence.js';
import { loadPrompt, PROMPTS } from './prompts.js';
import { JudgeSchema, parseReply, providerSchema, type JudgeReply } from './schemas.js';

export type Category = JudgeReply['category'];

export interface Verdict {
  result: FormResult;
  /** True when the LLM was asked (hard rules skip it). */
  llm: boolean;
  /** Set when the LLM's "unexpected" was downgraded for lack of a matching quote. */
  downgraded?: string;
}

/** A server error, or a console error from an uncaught exception or rejection. */
const UNCAUGHT = /^\[uncaught\]|uncaught|unhandled/i;

/**
 * Hard rules (AI-4), checked before any LLM call: a response ≥ 500 since the submit, or an
 * uncaught exception, is a crash whatever a model would say.
 */
export function hardRule(ev: Evidence): { reason: string; quote: string } | undefined {
  const fivexx = ev.failedRequests.find((l) => /=> \[5\d\d\]/.test(l));
  if (fivexx) return { reason: 'The server answered the submit with a 5xx error.', quote: fivexx };
  const uncaught = ev.consoleErrors.find((l) => UNCAUGHT.test(l));
  if (uncaught)
    return { reason: 'The page threw an uncaught error after the submit.', quote: uncaught };
  return undefined;
}

/** URLs on the form's own origin shown as paths: shorter, and port-independent for the cache. */
const local = (text: string, origin: string) => text.split(origin).join('');

/** The evidence part of the judge request; also the text an evidence quote must come from. */
export function evidenceText(ev: Evidence, origin: string): string {
  const list = (xs: readonly string[] | undefined) =>
    xs && xs.length ? xs.map((x) => `- ${x}`).join('\n') : '(none)';
  return local(
    [
      `Final URL: ${ev.url ?? '(unknown)'}`,
      'Requests since the submit:',
      list(ev.requests),
      'Failed requests:',
      list(ev.failedRequests),
      'Console errors:',
      list(ev.consoleErrors),
      'Snapshot excerpt:',
      ev.snapshotExcerpt ?? '(none)',
    ].join('\n'),
    origin,
  );
}

const squash = (s: string) =>
  s
    .toLowerCase()
    .replace(/^["'“”\s]+|["'“”\s]+$/g, '')
    .replace(/\\"/g, '"')
    .replace(/\s+/g, ' ');

/** True if the quote appears in the evidence (case and whitespace ignored, outer quotes dropped). */
export function quoteFound(quote: string, evidence: string): boolean {
  const q = squash(quote);
  return q.length > 0 && squash(evidence).includes(q);
}

export interface JudgeOptions {
  temperature: number;
}

/**
 * Judge one submitted set (3.8): hard rules first (no LLM call), else judge.v1 with JudgeSchema
 * (the judge provider is `smartJudgeModel` with `--smart`). An invalid reply is retried once,
 * then throws `LlmError`. "Unexpected" without a quote that appears in the evidence is
 * downgraded to "expected" (a guard against invented verdicts).
 */
export async function judgeResult(
  form: Pick<FormRecord, 'url'>,
  purpose: string,
  set: InputSet,
  ev: Evidence,
  llm: LlmProvider,
  opts: JudgeOptions,
): Promise<Verdict> {
  const base = { set: set.name, evidence: ev };
  const hard = hardRule(ev);
  if (hard) {
    return {
      llm: false,
      result: {
        ...base,
        verdict: 'unexpected',
        category: 'crash',
        reason: hard.reason,
        evidenceQuote: hard.quote,
      },
    };
  }

  const origin = new URL(form.url).origin;
  const evidence = evidenceText(ev, origin);
  const messages: Msg[] = [
    {
      role: 'user',
      content: [
        `Form purpose: ${purpose}`,
        `Form page: ${local(form.url, origin)}`,
        `Input set: ${set.name} (${set.kind})`,
        'Values:',
        JSON.stringify(set.values, null, 2),
        '',
        'Evidence after the submit:',
        evidence,
      ].join('\n'),
    },
  ];
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await llm.chat({
      purpose: 'judge',
      promptVersion: PROMPTS.judge,
      system: loadPrompt(PROMPTS.judge),
      messages,
      jsonSchema: providerSchema(JudgeSchema),
      temperature: opts.temperature,
    });
    const parsed = parseReply(JudgeSchema, reply.text);
    if (parsed.ok) {
      const j = parsed.value;
      if (j.verdict === 'unexpected' && !quoteFound(j.evidenceQuote, evidence)) {
        const why = j.evidenceQuote.trim() ? 'its quote is not in the evidence' : 'it has no quote';
        return {
          llm: true,
          downgraded: why,
          result: {
            ...base,
            verdict: 'expected',
            category: 'ok',
            reason: `Downgraded to expected (${why}): ${j.reason}`,
            evidenceQuote: j.evidenceQuote,
          },
        };
      }
      const category: Category =
        j.verdict === 'expected' ? 'ok' : j.category === 'ok' ? 'wrong-result' : j.category;
      return {
        llm: true,
        result: {
          ...base,
          verdict: j.verdict,
          category,
          reason: j.reason,
          evidenceQuote: j.evidenceQuote,
        },
      };
    }
    lastError = parsed.error;
    messages.push(
      { role: 'assistant', content: reply.text ?? '' },
      {
        role: 'user',
        content: `That reply is invalid: ${lastError}. Return JSON only, matching the schema.`,
      },
    );
  }
  throw new LlmError(`judge reply for "${set.name}" is invalid after one retry: ${lastError}`);
}

/**
 * The issue for an unexpected result: `form-unexpected`, title `<purpose>: <set> → <category>`.
 * Severity comes from the store's table (crash → critical, else major).
 */
export function toFinding(
  purpose: string,
  set: InputSet,
  r: FormResult,
  screenshot?: string,
): Finding {
  const category = r.category ?? 'wrong-result';
  return {
    type: 'form-unexpected',
    title: `${purpose}: ${set.name} → ${category}`,
    message: `${set.name}: ${r.reason}`,
    evidence: {
      set: set.name,
      values: set.values,
      reason: r.reason,
      evidenceQuote: r.evidenceQuote ?? '',
      failedRequests: r.evidence.failedRequests,
      consoleErrors: r.evidence.consoleErrors,
      category,
      ...(r.evidence.url !== undefined && { url: r.evidence.url }),
    },
    ...(screenshot !== undefined && { screenshot }),
  };
}
