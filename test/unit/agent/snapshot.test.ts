import { describe, expect, it } from 'vitest';
import {
  findAnchor,
  pageUrlOf,
  refLabel,
  snapshotYaml,
  trimSnapshot,
  trimToolResult,
} from '../../../src/agent/snapshot.js';
import { mcpFixture } from '../../helpers/fake-mcp.js';

const contact = mcpFixture('snapshot-contact.txt');
const signup = mcpFixture('snapshot-signup.txt');

describe('snapshot helpers', () => {
  it('extracts the YAML body, the page URL and element labels', () => {
    const yaml = snapshotYaml(signup);
    expect(yaml.startsWith('- generic')).toBe(true);
    expect(yaml).not.toContain('```');
    expect(pageUrlOf(signup)).toBe('http://localhost:3000/signup');
    const ref = /textbox "Email" \[ref=(\w+)\]/.exec(yaml)?.[1] ?? '';
    expect(refLabel(yaml, ref)).toBe('textbox "Email"');
    expect(refLabel(yaml, 'nope')).toBeUndefined();
    expect(snapshotYaml('### Result\nno snapshot')).toBe('');
  });

  it('anchors on a form role, else a labelled field, else a text node (B07 contact)', () => {
    expect(findAnchor(['- main', '  - form "Sign up"', '  - textbox "Email"'], ['Email'])).toBe(1);
    const lines = snapshotYaml(signup).split('\n');
    expect(lines[findAnchor(lines, ['Name'])]).toMatch(/: Name$|textbox "Name"/);
    const c = snapshotYaml(contact).split('\n');
    expect(c[findAnchor(c, ['Your name'])]).toMatch(/paragraph .*: Your name$/);
    expect(findAnchor(c, ['Nothing like this'])).toBe(-1);
  });

  it('keeps ±N lines around the anchor and fits the cap, deterministically', () => {
    const yaml = snapshotYaml(signup);
    const t = trimSnapshot(yaml, ['Email'], { before: 3, after: 3, maxChars: 6000 });
    expect(t.split('\n')).toHaveLength(7);
    expect(t).toContain('textbox "Email"');
    const capped = trimSnapshot(yaml, ['Email'], { before: 80, after: 80, maxChars: 400 });
    expect(capped.length).toBeLessThanOrEqual(400);
    expect(capped).toContain('textbox "Email"');
    expect(trimSnapshot(yaml, ['Email'], { before: 80, after: 80, maxChars: 400 })).toBe(capped);
  });

  it('falls back to the main landmark without an anchor', () => {
    const t = trimSnapshot(snapshotYaml(contact), ['zzz'], { before: 0, after: 2, maxChars: 6000 });
    expect(t.split('\n')[0]).toMatch(/^\s*- main/);
  });

  it('caps tool results for the model, trimming snapshots around the form', () => {
    const big = signup.replace('```yaml\n', `\`\`\`yaml\n${'- generic\n'.repeat(2000)}`);
    const out = trimToolResult(big, ['Email'], 6000);
    expect(out.length).toBeLessThanOrEqual(6000);
    expect(out).toContain('- Page URL: http://localhost:3000/signup');
    expect(out).toContain('textbox "Email"');
    expect(out.endsWith('```')).toBe(true);
    expect(trimToolResult('x'.repeat(7000), [], 6000)).toHaveLength(6000);
    expect(trimToolResult('short', [])).toBe('short');
  });
});
