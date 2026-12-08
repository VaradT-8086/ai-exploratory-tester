// Key-shaped test values, built at runtime so no source file contains a literal that a secret
// scanner (or our own `git grep` check) would flag.

/** Matches `AIza[0-9A-Za-z_-]{35}`, the Google API key shape. */
export const FAKE_GOOGLE_KEY = ['AIza', 'Sy', 'X'.repeat(33)].join('');
/** Matches `sk-[A-Za-z0-9_-]{20,}`, the OpenAI key shape. */
export const FAKE_OPENAI_KEY = ['sk', '-', 'Y'.repeat(24)].join('');
/** A second Google-shaped key that no test passes as a known secret (caught by shape alone). */
export const OTHER_GOOGLE_KEY = ['AIza', 'Sy', 'Z'.repeat(33)].join('');
