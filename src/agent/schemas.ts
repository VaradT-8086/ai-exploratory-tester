import { z } from 'zod';
import type { JSONSchema } from '../llm/provider.js';

/** plan.v1 reply (section 14). */
export const PlanSchema = z.object({
  purpose: z.string().max(120),
  flow: z.enum(['signup', 'login', 'search', 'add-to-cart', 'checkout']).nullable(),
  sets: z
    .array(
      z.object({
        name: z.string().max(40),
        kind: z.enum(['realistic', 'edge']),
        values: z.record(z.string(), z.string()),
      }),
    )
    .min(1)
    .max(7),
});
export type PlanReply = z.infer<typeof PlanSchema>;

/** judge.v1 reply (section 14). */
export const JudgeSchema = z.object({
  verdict: z.enum(['expected', 'unexpected']),
  category: z.enum(['crash', 'accepted-invalid', 'rejected-valid', 'wrong-result', 'ok']),
  reason: z.string().max(200),
  evidenceQuote: z.string().max(300),
});
export type JudgeReply = z.infer<typeof JudgeSchema>;

/**
 * `z.toJSONSchema` output made safe for both structured-output APIs: no `$schema`, and no
 * `propertyNames` (a 2020-12 keyword Gemini's schema subset doesn't list; keys are strings anyway).
 */
export function providerSchema(schema: z.ZodType): JSONSchema {
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v)
          .filter(([k]) => k !== '$schema' && k !== 'propertyNames')
          .map(([k, x]) => [k, strip(x)]),
      );
    }
    return v;
  };
  return strip(z.toJSONSchema(schema)) as JSONSchema;
}

/**
 * Parse a JSON reply and validate it with `schema`. Tolerates a ```json fence around the object.
 * Returns the value, or the reason it is invalid (sent back to the model on the one retry).
 */
export function parseReply<T>(
  schema: z.ZodType<T>,
  text: string | undefined,
): { ok: true; value: T } | { ok: false; error: string } {
  const raw = (text ?? '').trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, '$1');
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: raw ? 'the reply is not valid JSON' : 'the reply is empty' };
  }
  const r = schema.safeParse(json);
  if (r.success) return { ok: true, value: r.data };
  const first = r.error.issues
    .slice(0, 3)
    .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('; ');
  return { ok: false, error: `the reply does not match the schema (${first})` };
}
