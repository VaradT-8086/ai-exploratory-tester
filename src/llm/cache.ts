import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sha256 } from '../core/hash.js';
import type { ChatReply, ChatRequest, LlmProvider } from './provider.js';
import type { Meter } from './meter.js';

/** JSON with object keys sorted at every level, so equal values give equal text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  );
}

/** Who answers: provider, model and, for an OpenAI-compatible endpoint, its host. */
export interface CacheIdentity {
  provider: string;
  model: string;
  endpoint?: string;
}

/**
 * The cache key (AI-7): sha256 of the canonical JSON of everything that shapes the reply.
 * Tools count by name only (their schemas come from the pinned MCP version). No key, no time.
 */
export function cacheKey(id: CacheIdentity, req: ChatRequest): string {
  return sha256(
    canonicalJson({
      provider: id.provider,
      model: id.model,
      endpoint: id.endpoint ?? null,
      promptVersion: req.promptVersion,
      system: req.system,
      messages: req.messages,
      tools: (req.tools ?? []).map((t) => t.name).sort(),
      jsonSchema: req.jsonSchema ?? null,
      temperature: req.temperature ?? null,
    }),
  );
}

function isReply(v: unknown): v is ChatReply {
  const u = (v as { usage?: { input?: unknown; output?: unknown } } | null)?.usage;
  return typeof u?.input === 'number' && typeof u.output === 'number';
}

/** Replies on disk: `<dir>/<key[0..1]>/<key>.json` = `{ reply, createdAt }`. */
export class LlmCache {
  constructor(
    readonly dir: string,
    /** False with `--no-cache`: never read (writes still happen). */
    private readonly read = true,
  ) {}

  private file(key: string): string {
    return path.join(this.dir, key.slice(0, 2), `${key}.json`);
  }

  /** The stored reply, or undefined on a miss, a disabled read or an unreadable file. */
  async get(key: string): Promise<ChatReply | undefined> {
    if (!this.read) return undefined;
    try {
      const data = JSON.parse(await readFile(this.file(key), 'utf8')) as { reply?: unknown };
      return isReply(data.reply) ? data.reply : undefined;
    } catch {
      return undefined;
    }
  }

  /** Store a reply atomically (temp file, then rename). */
  async set(key: string, reply: ChatReply): Promise<void> {
    const file = this.file(key);
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, `${JSON.stringify({ reply, createdAt: new Date().toISOString() })}\n`);
    await rename(tmp, file);
  }
}

/** Callbacks for logging cache traffic (`--verbose`). */
export interface CacheEvents {
  onHit?: (key: string, req: ChatRequest) => void;
  onMiss?: (key: string, req: ChatRequest) => void;
}

/**
 * Check the cache before `inner` (which already does rate limiting and retries); count hits in
 * the meter; store fresh replies. The call budget is ticked for hits and misses alike.
 */
export function cachedProvider(
  inner: LlmProvider,
  cache: LlmCache,
  meter: Meter,
  id: CacheIdentity,
  events: CacheEvents = {},
): LlmProvider {
  return {
    name: inner.name,
    model: inner.model,
    async chat(req) {
      meter.assertBudget();
      const key = cacheKey(id, req);
      const hit = await cache.get(key);
      if (hit) {
        events.onHit?.(key, req);
        meter.record(hit.usage, inner.model, true);
        return hit;
      }
      events.onMiss?.(key, req);
      const reply = await inner.chat(req);
      meter.record(reply.usage, inner.model, false);
      await cache.set(key, reply);
      return reply;
    },
  };
}
