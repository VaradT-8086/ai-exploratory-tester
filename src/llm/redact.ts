/** Key-shaped strings: Google (`AIza…`) and OpenAI (`sk-…`) API keys. */
const KEY_SHAPES = [/AIza[0-9A-Za-z_-]{35}/g, /sk-[A-Za-z0-9_-]{20,}/g];

/**
 * Remove secrets from text that may travel upward (error messages): every given secret value
 * and anything shaped like an API key becomes `[redacted]`.
 */
export function redact(text: string, secrets: readonly (string | undefined)[] = []): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 8) out = out.split(s).join('[redacted]');
  for (const re of KEY_SHAPES) out = out.replace(re, '[redacted]');
  return out;
}
