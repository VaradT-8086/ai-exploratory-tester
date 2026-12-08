import { describe, expect, it } from 'vitest';
import { createLogger } from '../../../src/core/logger.js';

function capture(verbose = false) {
  const lines: string[] = [];
  const log = createLogger({ verbose, color: false, write: (l) => lines.push(l) });
  return { log, lines };
}

describe('createLogger', () => {
  it('hides debug lines unless verbose', () => {
    const { log, lines } = capture(false);
    log.debug('hidden');
    log.info('shown');
    expect(lines).toEqual(['shown']);
  });

  it('shows debug lines when verbose', () => {
    const { log, lines } = capture(true);
    log.debug('skip (denylist): "Delete account"');
    expect(lines).toEqual(['debug skip (denylist): "Delete account"']);
  });

  it('tags warn and error lines', () => {
    const { log, lines } = capture();
    log.warn('careful');
    log.error('broken');
    expect(lines).toEqual(['warn careful', 'error broken']);
  });

  it('prints info lines verbatim, for the per-page progress line', () => {
    const { log, lines } = capture();
    log.info('[12/50] d2 /products/3 (200, 812ms, 2 issues)');
    expect(lines).toEqual(['[12/50] d2 /products/3 (200, 812ms, 2 issues)']);
  });

  it('nests child prefixes and shares the parent settings', () => {
    const { log, lines } = capture(true);
    const agent = log.child('agent');
    agent.info('start');
    agent.child('mcp').debug('spawned');
    log.info('root');
    expect(lines).toEqual(['[agent] start', 'debug [agent] [mcp] spawned', 'root']);
  });

  it('emits ANSI colour codes only when colour is on', () => {
    const lines: string[] = [];
    const log = createLogger({ color: true, write: (l) => lines.push(l) });
    log.error('x');
    expect(lines[0]).toContain('\u001b[');
  });
});
