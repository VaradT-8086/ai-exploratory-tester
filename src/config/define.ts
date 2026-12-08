import type { ConfigInput } from './schema.js';

/** Identity helper that gives `explorer.config.ts` editor autocomplete and type checking. */
export function defineConfig(c: ConfigInput): typeof c {
  return c;
}
