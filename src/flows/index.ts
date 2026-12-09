import path from 'node:path';
import type { Logger } from '../core/logger.js';
import type { Flow, FlowKind, FlowTest, FormRecord, PageRecord } from '../core/types.js';
import { renderSpec, toSpec, type GenCase } from './codegen.js';
import { labelFlows } from './label.js';
import { runSpec, writeSpec, type SpecRun, type VerifyOptions } from './verify.js';

/** The part of the run store test generation reads and writes. */
export interface FlowStore {
  readonly forms: readonly FormRecord[];
  readonly pages: readonly PageRecord[];
  addFlow(f: Flow): void;
}

export interface FlowConfig {
  baseURL: string;
  cwd: string;
  /** `tests.outDir`, absolute. */
  outDir: string;
  flows: readonly FlowKind[];
  /** Run date for the spec header (YYYY-MM-DD). */
  date: string;
  storageState?: string;
  dropEnv?: readonly string[];
}

export interface FlowDeps {
  run: (code: string, name: string, opts: VerifyOptions) => Promise<SpecRun>;
  write: (code: string, name: string, outDir: string) => Promise<string>;
}

const DEFAULT_DEPS: FlowDeps = { run: runSpec, write: writeSpec };

const toFlowTest = (c: GenCase, ok: boolean, error?: string): FlowTest => ({
  name: c.name,
  ok,
  ...(c.derived && { derived: true }),
  set: c.set,
  values: c.values,
  form: c.form,
  ...(error !== undefined && { error }),
});

/**
 * GEN-3 for one flow: run its spec once on the live app; drop the tests that fail (each is kept
 * in `flow.tests` with its error, never silently), regenerate, and run the pruned spec again.
 * Only a spec whose happy path (if any) passes and whose second run is all green is written.
 */
export async function verifyFlow(
  flow: Flow,
  forms: readonly FormRecord[],
  cfg: FlowConfig,
  deps: FlowDeps = DEFAULT_DEPS,
): Promise<Flow> {
  const out: Flow = { ...flow, verified: false };
  const spec = toSpec(flow, forms, { date: cfg.date });
  if ('skip' in spec) return { ...out, failReason: spec.skip };
  if (spec.notes.length) out.notes = spec.notes;

  const opts: VerifyOptions = {
    baseURL: cfg.baseURL,
    cwd: cfg.cwd,
    ...(cfg.storageState && { storageState: cfg.storageState }),
    ...(cfg.dropEnv && { dropEnv: cfg.dropEnv }),
  };
  const first = await deps.run(spec.code, flow.kind, opts);
  const resultOf = (run: SpecRun, c: GenCase) => run.tests.find((t) => t.name === c.name);
  if (first.error && first.tests.length === 0) {
    return {
      ...out,
      code: spec.code,
      tests: spec.cases.map((c) => toFlowTest(c, false, first.error)),
      failReason: `the spec did not run: ${first.error}`,
    };
  }
  const failed = spec.cases.filter((c) => resultOf(first, c)?.ok !== true);
  const kept = spec.cases.filter((c) => !failed.includes(c));
  const dropped = failed.map((c) =>
    toFlowTest(c, false, resultOf(first, c)?.error ?? 'no result in the report'),
  );
  // The happy path, when the flow has one, must pass; otherwise at least one test must.
  const happy = spec.cases.find((c) => c.happy);
  if ((happy && failed.includes(happy)) || kept.length === 0) {
    return {
      ...out,
      code: spec.code,
      tests: [...kept.map((c) => toFlowTest(c, true)), ...dropped],
      failReason: happy
        ? `the happy path failed: ${resultOf(first, happy)?.error ?? 'no result'}`
        : 'every test failed',
    };
  }

  let code = spec.code;
  if (failed.length > 0) {
    code = renderSpec(flow, forms, kept, { date: cfg.date });
    const second = await deps.run(code, flow.kind, opts);
    const bad = kept.filter((c) => resultOf(second, c)?.ok !== true);
    if (second.error || bad.length > 0) {
      return {
        ...out,
        code,
        tests: [
          ...kept.map((c) => {
            const r = resultOf(second, c);
            return toFlowTest(c, r?.ok === true, r?.ok ? undefined : (r?.error ?? second.error));
          }),
          ...dropped,
        ],
        failReason: `the pruned spec failed on its second run: ${
          bad.map((c) => c.name).join(', ') || second.error
        }`,
      };
    }
  }
  const file = await deps.write(code, flow.kind, cfg.outDir);
  return {
    ...out,
    verified: true,
    testFile: path.relative(cfg.cwd, file).split(path.sep).join('/'),
    tests: [...kept.map((c) => toFlowTest(c, true)), ...dropped],
  };
}

/**
 * GEN-1..3: label the probed forms with flows, generate a spec per flow, verify it on the live
 * app and write the passing ones. Every flow is recorded in the store, verified or not. A
 * failure never stops the run: it becomes the flow's `failReason`.
 */
export async function generateFlows(
  store: FlowStore,
  cfg: FlowConfig,
  log: Pick<Logger, 'info' | 'warn'>,
  deps: FlowDeps = DEFAULT_DEPS,
): Promise<Flow[]> {
  const flows = labelFlows(store.forms, store.pages, cfg.flows);
  const done: Flow[] = [];
  for (const flow of flows) {
    let result: Flow;
    try {
      result = await verifyFlow(flow, store.forms, cfg, deps);
    } catch (err) {
      result = { ...flow, verified: false, failReason: (err as Error).message };
    }
    store.addFlow(result);
    done.push(result);
    const tests = result.tests ?? [];
    const kept = tests.filter((t) => t.ok).length;
    log.info(
      `tests: ${flow.kind} → ` +
        (result.verified
          ? `${result.testFile} (${kept} passed${tests.length > kept ? `, ${tests.length - kept} dropped` : ''})`
          : `not verified: ${result.failReason ?? 'unknown'}`),
    );
    for (const t of tests.filter((x) => !x.ok)) {
      log.warn(`tests: dropped "${t.name}": ${t.error ?? 'failed'}`);
    }
  }
  return done;
}
