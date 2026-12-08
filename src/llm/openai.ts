import OpenAI from 'openai';
import type {
  ChatCompletion,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionMessageParam,
} from 'openai/resources/chat/completions';
import { LlmError } from '../core/errors.js';
import { toLlmError } from './errors.js';
import type { ChatReply, ChatRequest, LlmProvider, ToolCall } from './provider.js';

const TIMEOUT_MS = 60_000;

/**
 * Gemini's OpenAI-compatible endpoint returns Gemini 3 thought signatures on tool calls as
 * `extra_content.google.thought_signature`, and wants them back on the next turn. The OpenAI
 * types don't know the field.
 */
interface ExtraContent {
  extra_content?: { google?: { thought_signature?: string } };
}

/** Our neutral messages as chat-completions messages (system prompt first). */
export function toOpenAIMessages(req: ChatRequest): ChatCompletionMessageParam[] {
  const out: ChatCompletionMessageParam[] = [{ role: 'system', content: req.system }];
  for (const m of req.messages) {
    if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
    } else if (m.role === 'assistant') {
      const calls = (m.toolCalls ?? []).map((c) => ({
        id: c.id,
        type: 'function' as const,
        function: { name: c.name, arguments: JSON.stringify(c.args) },
        ...(c.signature !== undefined && {
          extra_content: { google: { thought_signature: c.signature } },
        }),
      }));
      out.push({
        role: 'assistant',
        content: m.content || null,
        ...(calls.length && { tool_calls: calls }),
      });
    } else out.push({ role: 'user', content: m.content });
  }
  return out;
}

/** A request as chat-completions parameters. */
export function toOpenAI(model: string, req: ChatRequest): ChatCompletionCreateParamsNonStreaming {
  return {
    model,
    messages: toOpenAIMessages(req),
    ...(req.temperature !== undefined && { temperature: req.temperature }),
    ...(req.tools?.length && {
      tools: req.tools.map((t) => ({
        type: 'function' as const,
        function: { name: t.name, description: t.description, parameters: t.parameters },
      })),
    }),
    ...(req.jsonSchema && {
      response_format: {
        type: 'json_schema' as const,
        json_schema: { name: `${req.purpose}_result`, schema: req.jsonSchema, strict: false },
      },
    }),
  };
}

/** A chat completion as our reply. Tool-call arguments that aren't JSON are an LlmError. */
export function fromOpenAI(res: Pick<ChatCompletion, 'choices' | 'usage'>): ChatReply {
  const msg = res.choices[0]?.message;
  const toolCalls: ToolCall[] = [];
  for (const c of msg?.tool_calls ?? []) {
    if (c.type !== 'function') continue;
    let args: unknown;
    try {
      args = c.function.arguments ? JSON.parse(c.function.arguments) : {};
    } catch {
      throw new LlmError(`openai: tool call ${c.function.name} has invalid JSON arguments`);
    }
    const signature = (c as ExtraContent).extra_content?.google?.thought_signature;
    toolCalls.push({
      id: c.id,
      name: c.function.name,
      args: args && typeof args === 'object' ? (args as Record<string, unknown>) : {},
      ...(signature !== undefined && { signature }),
    });
  }
  return {
    ...(msg?.content && { text: msg.content }),
    ...(toolCalls.length && { toolCalls }),
    usage: { input: res.usage?.prompt_tokens ?? 0, output: res.usage?.completion_tokens ?? 0 },
  };
}

/** The slice of the SDK this adapter uses (injectable for tests). */
export interface OpenAIClient {
  chat: {
    completions: { create(p: ChatCompletionCreateParamsNonStreaming): Promise<ChatCompletion> };
  };
}

/** OpenAI chat completions, or any compatible endpoint via `llm.baseURL` (M-09). */
export class OpenAIProvider implements LlmProvider {
  readonly name = 'openai' as const;
  private readonly client: OpenAIClient;
  private readonly apiKey: string;

  constructor(
    readonly model: string,
    opts: { apiKey: string; baseURL?: string; client?: OpenAIClient },
  ) {
    this.apiKey = opts.apiKey;
    // Retries are ours (retry.ts), so the SDK's own are off.
    this.client =
      opts.client ??
      new OpenAI({
        apiKey: opts.apiKey,
        maxRetries: 0,
        timeout: TIMEOUT_MS,
        ...(opts.baseURL && { baseURL: opts.baseURL }),
      });
  }

  async chat(req: ChatRequest): Promise<ChatReply> {
    try {
      return fromOpenAI(await this.client.chat.completions.create(toOpenAI(this.model, req)));
    } catch (err) {
      const headers = (err as { headers?: { get?: (k: string) => string | null } }).headers;
      throw toLlmError(err, 'openai', [this.apiKey], headers?.get?.('retry-after'));
    }
  }
}
