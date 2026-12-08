import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Prompt versions in use. A changed prompt gets a new file (v2), never an edit (section 14). */
export const PROMPTS = { plan: 'plan.v1', act: 'act.v1', judge: 'judge.v1' } as const;
export type PromptVersion = (typeof PROMPTS)[keyof typeof PROMPTS];

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'prompts');
const loaded = new Map<string, string>();

/** The text of `src/agent/prompts/<version>.md` (copied to `dist/` by the build), trimmed. */
export function loadPrompt(version: PromptVersion): string {
  let text = loaded.get(version);
  if (text === undefined) {
    text = readFileSync(path.join(DIR, `${version}.md`), 'utf8').trim();
    loaded.set(version, text);
  }
  return text;
}
