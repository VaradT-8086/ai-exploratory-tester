import {
  GoogleGenAI,
  type Content,
  type GenerateContentParameters,
  type GenerateContentResponse,
  type Part,
} from '@google/genai';
import { toLlmError } from './errors.js';
import type { ChatReply, ChatRequest, LlmProvider, ToolCall } from './provider.js';

const TIMEOUT_MS = 60_000;

/** Our neutral messages as Gemini `contents`. Consecutive tool results share one user turn. */
export function toGeminiContents(messages: ChatRequest['messages']): Content[] {
  const contents: Content[] = [];
  for (const m of messages) {
    if (m.role === 'tool') {
      const part: Part = {
        functionResponse: { id: m.toolCallId, name: m.name, response: { output: m.content } },
      };
      const last = contents.at(-1);
      if (last?.role === 'user' && last.parts?.every((p) => p.functionResponse)) {
        last.parts.push(part);
      } else contents.push({ role: 'user', parts: [part] });
      continue;
    }
    const parts: Part[] = m.content ? [{ text: m.content }] : [];
    for (const c of m.role === 'assistant' ? (m.toolCalls ?? []) : []) {
      parts.push({
        functionCall: { id: c.id, name: c.name, args: c.args },
        ...(c.signature !== undefined && { thoughtSignature: c.signature }),
      });
    }
    contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts });
  }
  return contents;
}

/** A request as `generateContent` parameters. */
export function toGemini(model: string, req: ChatRequest): GenerateContentParameters {
  return {
    model,
    contents: toGeminiContents(req.messages),
    config: {
      systemInstruction: req.system,
      ...(req.temperature !== undefined && { temperature: req.temperature }),
      ...(req.tools?.length && {
        tools: [
          {
            functionDeclarations: req.tools.map((t) => ({
              name: t.name,
              description: t.description,
              parametersJsonSchema: t.parameters,
            })),
          },
        ],
      }),
      ...(req.jsonSchema && {
        responseMimeType: 'application/json',
        responseJsonSchema: req.jsonSchema,
      }),
    },
  };
}

/** A Gemini response as our reply. Output tokens include thinking tokens (billed as output). */
export function fromGemini(
  res: Pick<GenerateContentResponse, 'candidates' | 'usageMetadata'>,
): ChatReply {
  const parts = res.candidates?.[0]?.content?.parts ?? [];
  const text = parts
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('');
  const toolCalls: ToolCall[] = [];
  for (const p of parts) {
    if (!p.functionCall?.name) continue;
    toolCalls.push({
      id: p.functionCall.id ?? `call_${toolCalls.length + 1}`,
      name: p.functionCall.name,
      args: p.functionCall.args ?? {},
      ...(p.thoughtSignature !== undefined && { signature: p.thoughtSignature }),
    });
  }
  const u = res.usageMetadata;
  return {
    ...(text && { text }),
    ...(toolCalls.length && { toolCalls }),
    usage: {
      input: u?.promptTokenCount ?? 0,
      output: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0),
    },
  };
}

/** The slice of the SDK this adapter uses (injectable for tests). */
export interface GeminiClient {
  models: { generateContent(p: GenerateContentParameters): Promise<GenerateContentResponse> };
}

/** Gemini through `@google/genai` (M-09). */
export class GeminiProvider implements LlmProvider {
  readonly name = 'gemini' as const;
  private readonly client: GeminiClient;
  private readonly apiKey: string;

  constructor(
    readonly model: string,
    opts: { apiKey: string; client?: GeminiClient },
  ) {
    this.apiKey = opts.apiKey;
    this.client =
      opts.client ?? new GoogleGenAI({ apiKey: opts.apiKey, httpOptions: { timeout: TIMEOUT_MS } });
  }

  async chat(req: ChatRequest): Promise<ChatReply> {
    try {
      return fromGemini(await this.client.models.generateContent(toGemini(this.model, req)));
    } catch (err) {
      throw toLlmError(err, 'gemini', [this.apiKey]);
    }
  }
}
