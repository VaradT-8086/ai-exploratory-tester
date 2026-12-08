import { createHash } from 'node:crypto';

/** Hex SHA-256 of a UTF-8 string. */
export function sha256(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

/** First `n` hex characters of `sha256(s)`, used for page, issue and form IDs. */
export function shortHash(s: string, n = 12): string {
  if (!Number.isInteger(n) || n < 1 || n > 64) {
    throw new RangeError(`shortHash length must be an integer from 1 to 64, got ${n}`);
  }
  return sha256(s).slice(0, n);
}
