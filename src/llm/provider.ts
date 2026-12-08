import type { ResolvedConfig } from '../config/load.js';
import { ConfigError, LlmError } from '../core/errors.js';
import { FakeProvider } from './fake.js';
import { GeminiProvider } from './gemini.js';
import { OpenAIProvider } from './openai.js';

/** A JSON Schema object (from `z.toJSONSchema` or an MCP tool's `inputSchema`). */
export type JSONSchema = Record<string, unknown>;

export interface ToolDef {
  name: string;
  description: string;
  parameters: JSONSchema;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /**
   * Opaque provider data that must be sent back with this call in the next turn (Gemini 3
   * "thought signatures"). Not part of section 6; additive.
   */
  signature?: string;
}

export type Msg =
  | { role: 'user' | 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

export type Purpose = 'plan' | 'act' | 'judge';

export interface ChatRequest {
  purpose: Purpose;
  /** e.g. `plan.v1`; part of the cache key, so a prompt change never reuses old replies. */
  promptVersion: string;
  system: string;
  messages: Msg[];
  tools?: ToolDef[];
  jsonSchema?: JSONSchema;
  temperature?: number;
}

export interface ChatReply {
  text?: string;
  toolCalls?: ToolCall[];
  usage: { input: number; output: number };
}

export interface LlmProvider {
  readonly name: 'gemini' | 'openai' | 'fake';
  readonly model: string;
  chat(req: ChatRequest): Promise<ChatReply>;
}

/** The part of the resolved config a provider needs. */
export type ProviderConfig = Pick<ResolvedConfig['llm'], 'provider' | 'apiKeyEnv' | 'baseURL'>;

/**
 * A real provider for `model`. The key is read from `env[llm.apiKeyEnv]` and never stored
 * anywhere else. Under Vitest, real providers are refused (tests must use FakeProvider) unless
 * `EXPLORER_ALLOW_REAL_LLM=1` is set by hand.
 */
export function createProvider(
  llm: ProviderConfig,
  model: string,
  env: NodeJS.ProcessEnv = process.env,
): LlmProvider {
  if (env.VITEST && env.EXPLORER_ALLOW_REAL_LLM !== '1') {
    throw new LlmError(
      `Real LLM providers are disabled under Vitest (asked for ${llm.provider}); use FakeProvider.`,
    );
  }
  const apiKey = env[llm.apiKeyEnv]?.trim();
  if (!apiKey) throw new ConfigError(`${llm.apiKeyEnv} is not set.`);
  return llm.provider === 'gemini'
    ? new GeminiProvider(model, { apiKey })
    : new OpenAIProvider(model, { apiKey, ...(llm.baseURL && { baseURL: llm.baseURL }) });
}

export { FakeProvider };
