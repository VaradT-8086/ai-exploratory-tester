import { describe, expect, it } from 'vitest';
import { namedLines } from '../../../src/crawler/spa.js';

describe('namedLines', () => {
  const snap = [
    '- heading "Your account" [level=1]',
    '- tablist "Account sections":',
    '  - tab "Overview" [selected]',
    '  - tab "Orders"',
    '- tabpanel "Overview":',
    '  - heading "Orders" [level=2]',
    '  - paragraph: Loading orders…',
    '  - link "Back":',
    '    - /url: /products',
    '  - button',
    '  - text: plain',
  ].join('\n');

  it('keeps role and name, drops attributes, unnamed nodes and text', () => {
    expect(namedLines(snap)).toEqual([
      'heading "Your account"',
      'tablist "Account sections"',
      '  tab "Overview"',
      '  tab "Orders"',
      'tabpanel "Overview"',
      '  heading "Orders"',
      '  link "Back"',
    ]);
  });

  it('ignores loading text, so a finished view keeps the same key', () => {
    const done = snap.replace('paragraph: Loading orders…', 'paragraph: You have no orders yet.');
    expect(namedLines(done)).toEqual(namedLines(snap));
  });

  it('handles escaped quotes in names', () => {
    expect(namedLines('- button "Say \\"hi\\""')).toEqual(['button "Say \\"hi\\""']);
  });
});
