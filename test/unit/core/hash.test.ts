import { describe, expect, it } from 'vitest';
import { sha256, shortHash } from '../../../src/core/hash.js';

describe('sha256', () => {
  it('matches the known digest of the empty string', () => {
    expect(sha256('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('matches the known digest of "abc"', () => {
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('is stable across calls', () => {
    expect(sha256('http://localhost:3000/|')).toBe(sha256('http://localhost:3000/|'));
  });

  it('hashes unicode as UTF-8', () => {
    expect(sha256('é')).toBe(sha256('é'));
    expect(sha256('é')).not.toBe(sha256('é'));
  });
});

describe('shortHash', () => {
  it('defaults to 12 hex characters taken from the full digest', () => {
    const h = shortHash('abc');
    expect(h).toMatch(/^[0-9a-f]{12}$/);
    expect(sha256('abc').startsWith(h)).toBe(true);
  });

  it('honours a custom length', () => {
    expect(shortHash('abc', 8)).toBe('ba7816bf');
    expect(shortHash('abc', 64)).toBe(sha256('abc'));
  });

  it('gives different hashes for different inputs', () => {
    expect(shortHash('a')).not.toBe(shortHash('b'));
  });

  it('rejects invalid lengths', () => {
    expect(() => shortHash('abc', 0)).toThrow(RangeError);
    expect(() => shortHash('abc', 65)).toThrow(RangeError);
    expect(() => shortHash('abc', 2.5)).toThrow(RangeError);
  });
});
