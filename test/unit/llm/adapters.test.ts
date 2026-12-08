import type { GenerateContentResponse } from '@google/genai';
import type { ChatCompletion } from 'openai/resources/chat/completions';
import { describe, expect, it } from 'vitest';
import { LlmError } from '../../../src/core/errors.js';
import { fromGemini, GeminiProvider, toGemini } from '../../../src/llm/gemini.js';
import { fromOpenAI, OpenAIProvider, toOpenAI } from '../../../src/llm/openai.js';
import type { ChatRequest } from '../../../src/llm/provider.js';
import { FAKE_GOOGLE_KEY, FAKE_OPENAI_KEY } from '../../helpers/fake-keys.js';

/** A plan-like JSON request and an act-like tool conversation, as the agent will send them. */
const JSON_REQ: ChatRequest = {
  purpose: 'plan',
  promptVersion: 'plan.v1',
  system: 'Return JSON only.',
  messages: [{ role: 'user', content: 'Form: Name, Email' }],
  jsonSchema: { type: 'object', properties: { purpose: { type: 'string' } } },
  temperature: 0,
};
const TOOL_REQ: ChatRequest = {
  purpose: 'act',
  promptVersion: 'act.v1',
  system: 'You control a browser.',
  messages: [
    { role: 'user', content: 'Fill the form.' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [
        { id: 'c1', name: 'browser_snapshot', args: {}, signature: 'sig-1' },
        { id: 'c2', name: 'browser_click', args: { target: 'e5' } },
      ],
    },
    { role: 'tool', toolCallId: 'c1', name: 'browser_snapshot', content: '- textbox "Name"' },
    { role: 'tool', toolCallId: 'c2', name: 'browser_click', content: 'Clicked' },
  ],
  tools: [
    {
      name: 'browser_click',
      description: 'Click',
      parameters: { type: 'object', properties: { target: { type: 'string' } } },
    },
  ],
  temperature: 0.2,
};

describe('Gemini mapping', () => {
  it('maps JSON mode, system prompt and temperature', () => {
    expect(toGemini('m', JSON_REQ)).toEqual({
      model: 'm',
      contents: [{ role: 'user', parts: [{ text: 'Form: Name, Email' }] }],
      config: {
        systemInstruction: 'Return JSON only.',
        temperature: 0,
        responseMimeType: 'application/json',
        responseJsonSchema: JSON_REQ.jsonSchema,
      },
    });
  });

  it('maps tool calls (with thought signatures), tool results and declarations', () => {
    const p = toGemini('m', TOOL_REQ);
    expect(p.contents).toEqual([
      { role: 'user', parts: [{ text: 'Fill the form.' }] },
      {
        role: 'model',
        parts: [
          {
            functionCall: { id: 'c1', name: 'browser_snapshot', args: {} },
            thoughtSignature: 'sig-1',
          },
          { functionCall: { id: 'c2', name: 'browser_click', args: { target: 'e5' } } },
        ],
      },
      // Both results in one user turn, as Gemini expects.
      {
        role: 'user',
        parts: [
          {
            functionResponse: {
              id: 'c1',
              name: 'browser_snapshot',
              response: { output: '- textbox "Name"' },
            },
          },
          {
            functionResponse: { id: 'c2', name: 'browser_click', response: { output: 'Clicked' } },
          },
        ],
      },
    ]);
    expect(p.config?.tools).toEqual([
      {
        functionDeclarations: [
          {
            name: 'browser_click',
            description: 'Click',
            parametersJsonSchema: TOOL_REQ.tools?.[0]?.parameters,
          },
        ],
      },
    ]);
  });

  it('reads text, function calls (keeping signatures) and usage incl. thinking tokens', () => {
    const res = {
      candidates: [
        {
          content: {
            role: 'model',
            parts: [
              { text: 'thinking…', thought: true },
              { text: 'Let me look.' },
              {
                functionCall: { id: 'x9', name: 'browser_snapshot', args: {} },
                thoughtSignature: 'abc',
              },
              { functionCall: { name: 'browser_click', args: { target: 'e2' } } },
            ],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 12 },
    } as unknown as GenerateContentResponse;
    expect(fromGemini(res)).toEqual({
      text: 'Let me look.',
      toolCalls: [
        { id: 'x9', name: 'browser_snapshot', args: {}, signature: 'abc' },
        { id: 'call_2', name: 'browser_click', args: { target: 'e2' } },
      ],
      usage: { input: 120, output: 42 },
    });
  });

  it('turns SDK errors into redacted LlmErrors with retry facts', async () => {
    const key = FAKE_GOOGLE_KEY;
    const client = {
      models: {
        generateContent: () =>
          Promise.reject(
            Object.assign(
              new Error(
                `{"error":{"code":429,"message":"Quota exceeded for key ${key}","details":[{"retryDelay":"17s"}]}}`,
              ),
              { status: 429 },
            ),
          ),
      },
    };
    const p = new GeminiProvider('m', { apiKey: key, client });
    const err = (await p.chat(JSON_REQ).catch((e: unknown) => e)) as LlmError;
    expect(err).toBeInstanceOf(LlmError);
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBe(17_000);
    expect(err.dailyQuota).toBe(false);
    expect(err.message).not.toContain(key);
    expect(err.message).toContain('[redacted]');
  });

  it('flags per-day quota exhaustion', async () => {
    const client = {
      models: {
        generateContent: () =>
          Promise.reject(
            Object.assign(new Error('quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier'), {
              status: 429,
            }),
          ),
      },
    };
    const err = (await new GeminiProvider('m', { apiKey: 'k'.repeat(39), client })
      .chat(JSON_REQ)
      .catch((e: unknown) => e)) as LlmError;
    expect(err.dailyQuota).toBe(true);
  });
});

describe('OpenAI mapping', () => {
  it('maps JSON-schema output', () => {
    expect(toOpenAI('gemini-3.1-flash-lite', JSON_REQ)).toEqual({
      model: 'gemini-3.1-flash-lite',
      messages: [
        { role: 'system', content: 'Return JSON only.' },
        { role: 'user', content: 'Form: Name, Email' },
      ],
      temperature: 0,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'plan_result', schema: JSON_REQ.jsonSchema, strict: false },
      },
    });
  });

  it('maps tool calls (echoing Gemini signatures) and tool results', () => {
    const p = toOpenAI('m', TOOL_REQ);
    expect(p.messages.slice(2)).toEqual([
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'browser_snapshot', arguments: '{}' },
            extra_content: { google: { thought_signature: 'sig-1' } },
          },
          {
            id: 'c2',
            type: 'function',
            function: { name: 'browser_click', arguments: '{"target":"e5"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: '- textbox "Name"' },
      { role: 'tool', tool_call_id: 'c2', content: 'Clicked' },
    ]);
    expect(p.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'browser_click',
          description: 'Click',
          parameters: TOOL_REQ.tools?.[0]?.parameters,
        },
      },
    ]);
  });

  it('reads text, tool calls and usage', () => {
    const res = {
      choices: [
        {
          message: {
            role: 'assistant',
            content: 'DONE: submitted',
            tool_calls: [
              {
                id: 't1',
                type: 'function',
                function: { name: 'browser_type', arguments: '{"text":"Ada"}' },
                extra_content: { google: { thought_signature: 'zz' } },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 50, completion_tokens: 7 },
    } as unknown as ChatCompletion;
    expect(fromOpenAI(res)).toEqual({
      text: 'DONE: submitted',
      toolCalls: [{ id: 't1', name: 'browser_type', args: { text: 'Ada' }, signature: 'zz' }],
      usage: { input: 50, output: 7 },
    });
  });

  it('rejects tool arguments that are not JSON', () => {
    const res = {
      choices: [
        {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              { id: 't', type: 'function', function: { name: 'x', arguments: '{oops' } },
            ],
          },
        },
      ],
    } as unknown as ChatCompletion;
    expect(() => fromOpenAI(res)).toThrow(/invalid JSON arguments/);
  });

  it('maps SDK errors with Retry-After, without the key', async () => {
    const key = FAKE_OPENAI_KEY;
    const client = {
      chat: {
        completions: {
          create: () =>
            Promise.reject(
              Object.assign(new Error(`503 overloaded (key ${key})`), {
                status: 503,
                headers: new Headers({ 'retry-after': '3' }),
              }),
            ),
        },
      },
    };
    const err = (await new OpenAIProvider('m', { apiKey: key, client })
      .chat(JSON_REQ)
      .catch((e: unknown) => e)) as LlmError;
    expect(err.status).toBe(503);
    expect(err.retryAfterMs).toBe(3000);
    expect(err.message).not.toContain(key);
  });
});
