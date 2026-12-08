import type { ChatReply, ChatRequest, LlmProvider, Purpose } from './provider.js';

type Scripted = ChatReply | ((req: ChatRequest) => ChatReply);

/**
 * A scripted provider for tests: replies are queued per purpose and returned in order. A call
 * with nothing queued throws, so an unexpected LLM call fails the test loudly.
 */
export class FakeProvider implements LlmProvider {
  readonly name = 'fake' as const;
  /** Every request received, in order (for assertions). */
  readonly calls: ChatRequest[] = [];
  private readonly queues = new Map<Purpose, Scripted[]>();

  constructor(readonly model = 'fake-model') {}

  /** Queue a reply (or a function of the request) for the next call with this purpose. */
  enqueue(purpose: Purpose, reply: Scripted): this {
    const q = this.queues.get(purpose) ?? [];
    q.push(reply);
    this.queues.set(purpose, q);
    return this;
  }

  /** Replies still queued for a purpose. */
  pending(purpose: Purpose): number {
    return this.queues.get(purpose)?.length ?? 0;
  }

  /** A scripted function may throw (e.g. an LlmError) to simulate a failed call. */
  // eslint-disable-next-line @typescript-eslint/require-await -- always reject, never throw sync
  async chat(req: ChatRequest): Promise<ChatReply> {
    this.calls.push(structuredClone(req));
    const next = this.queues.get(req.purpose)?.shift();
    if (!next) throw new Error(`FakeProvider: no reply queued for purpose "${req.purpose}"`);
    return structuredClone(typeof next === 'function' ? next(req) : next);
  }
}
