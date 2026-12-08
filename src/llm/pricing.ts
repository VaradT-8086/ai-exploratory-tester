/** USD per 1M tokens. */
export interface Price {
  in: number;
  out: number;
}

export interface PriceEntry extends Price {
  /** Later rates, oldest first: each applies from its `from` date (UTC, YYYY-MM-DD) on. */
  changes?: (Price & { from: string })[];
}

/**
 * Standard (paid) tier text prices, read 2026-12-09 from aistudio.google.com/docs/pricing,
 * the gemini-3.1-flash-lite model page and developers.openai.com/api/docs/pricing. The Gemini
 * models also have a free tier (billed $0), but the report shows the estimate at these rates.
 */
export const PRICES: Readonly<Record<string, PriceEntry>> = {
  'gemini-3.1-flash-lite': { in: 0.25, out: 1.5 },
  'gemini-3.8-flash': { in: 0.75, out: 3.75, changes: [{ from: '2027-01-01', in: 1.5, out: 7.5 }] },
  'gemini-3.6-flash': { in: 0.75, out: 3.75, changes: [{ from: '2027-01-01', in: 1.5, out: 7.5 }] },
  'gpt-6.1-terra': { in: 1.0, out: 5.0 },
  'gpt-6-luna': { in: 0.1, out: 0.5 },
};

/** The price of `model` on `at`, or undefined for a model we have no price for. */
export function priceFor(model: string, at: Date = new Date()): Price | undefined {
  const entry = PRICES[model];
  if (!entry) return undefined;
  const day = at.toISOString().slice(0, 10);
  let price: Price = { in: entry.in, out: entry.out };
  for (const c of entry.changes ?? []) if (day >= c.from) price = { in: c.in, out: c.out };
  return price;
}

/** Estimated cost in USD: `in/1e6 × price.in + out/1e6 × price.out` (undefined if unpriced). */
export function costUsd(
  model: string,
  usage: { input: number; output: number },
  at: Date = new Date(),
): number | undefined {
  const p = priceFor(model, at);
  return p && (usage.input / 1e6) * p.in + (usage.output / 1e6) * p.out;
}
