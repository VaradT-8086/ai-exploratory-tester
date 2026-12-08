import { describe, expect, it } from 'vitest';
import {
  BudgetExceeded,
  ConfigError,
  ExplorerError,
  LlmError,
  McpError,
} from '../../../src/core/errors.js';

describe('typed errors', () => {
  it('carry a code and their class name', () => {
    const cases: [ExplorerError, string, string][] = [
      [new BudgetExceeded('max-pages'), 'BUDGET_EXCEEDED', 'BudgetExceeded'],
      [new ConfigError('bad'), 'CONFIG', 'ConfigError'],
      [new McpError('down'), 'MCP', 'McpError'],
      [new LlmError('429', 429), 'LLM', 'LlmError'],
    ];
    for (const [err, code, name] of cases) {
      expect(err).toBeInstanceOf(ExplorerError);
      expect(err).toBeInstanceOf(Error);
      expect(err.code).toBe(code);
      expect(err.name).toBe(name);
    }
  });

  it('keeps extra fields', () => {
    expect(new BudgetExceeded('max-llm-calls').reason).toBe('max-llm-calls');
    expect(new ConfigError('invalid', ['a: b']).issues).toEqual(['a: b']);
    expect(new LlmError('rate limited', 429).status).toBe(429);
  });

  it('preserves the cause', () => {
    const cause = new Error('root');
    expect(new McpError('wrapped', { cause }).cause).toBe(cause);
  });
});
