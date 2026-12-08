/**
 * Helpers for the text that Playwright MCP returns: the YAML accessibility snapshot, the page URL
 * and element names by ref. Everything here is pure and deterministic, so prompts built from it
 * stay byte-identical across identical runs (cache keys).
 */

/** The YAML body of a tool result's `### Snapshot` block, or '' when there is none. */
export function snapshotYaml(text: string): string {
  const m = /```yaml\n([\s\S]*?)\n```/.exec(text);
  return m?.[1] ?? '';
}

/** `- Page URL: …` from a tool result, if present. */
export function pageUrlOf(text: string): string | undefined {
  return /^- Page URL: (\S+)/m.exec(text)?.[1];
}

/** `role "name"` of the element with this ref in a snapshot (`textbox "Email" [ref=e5]`). */
export function refLabel(yaml: string, ref: string): string | undefined {
  const esc = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const line = new RegExp(`^\\s*- (.*?)\\s*\\[ref=${esc}\\]`, 'm').exec(yaml)?.[1];
  return line?.replace(/\s*\[[^\]]*\]/g, '').trim();
}

export interface TrimOptions {
  /** Lines kept before the anchor. */
  before: number;
  /** Lines kept after the anchor. */
  after: number;
  /** Character cap of the result. */
  maxChars: number;
}

const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The index of the first line that looks like the form: a `form` role line, else the first
 * line that names one of the anchors (a field label) as an element name or a text node. -1 if
 * none matches.
 */
export function findAnchor(lines: readonly string[], anchors: readonly string[]): number {
  const form = lines.findIndex((l) => /^\s*- form\b/.test(l));
  if (form >= 0) return form;
  for (const a of anchors) {
    const t = a.trim();
    if (!t) continue;
    const re = new RegExp(`"${quote(t)}"|: ${quote(t)}\\s*$`, 'i');
    const i = lines.findIndex((l) => re.test(l));
    if (i >= 0) return i;
  }
  return -1;
}

/**
 * Keep the region of a snapshot around the form (AI-2 trimming): `before`/`after` lines around
 * the anchor, then drop lines from whichever end is farther from the anchor until it fits
 * `maxChars`. Without an anchor the snapshot is kept from the `main` landmark (or the top).
 * Never cuts a line in half except when a single line is longer than the cap.
 */
export function trimSnapshot(
  yaml: string,
  anchors: readonly string[],
  { before, after, maxChars }: TrimOptions,
): string {
  const lines = yaml.split('\n');
  let a = findAnchor(lines, anchors);
  if (a < 0)
    a = Math.max(
      0,
      lines.findIndex((l) => /^\s*- main\b/.test(l)),
    );
  let start = Math.max(0, a - before);
  let end = Math.min(lines.length, a + after + 1);
  const size = () => lines.slice(start, end).join('\n').length;
  while (size() > maxChars && end - start > 1) {
    if (a - start > end - 1 - a) start += 1;
    else end -= 1;
  }
  const out = lines.slice(start, end).join('\n');
  return out.length > maxChars ? out.slice(0, maxChars) : out;
}

/** Cap any tool result for the model; snapshots are trimmed around the form first. */
export function trimToolResult(text: string, anchors: readonly string[], maxChars = 6000): string {
  const yaml = snapshotYaml(text);
  if (yaml) {
    const head = text.slice(0, text.indexOf('```yaml'));
    const room = Math.max(1000, maxChars - head.length - 20);
    const body = trimSnapshot(yaml, anchors, { before: 80, after: 80, maxChars: room });
    return `${head}\`\`\`yaml\n${body}\n\`\`\``.slice(0, maxChars);
  }
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}
