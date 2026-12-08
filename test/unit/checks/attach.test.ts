import { EventEmitter } from 'node:events';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { attach, emptyEvents } from '../../../src/checks/attach.js';
import { setCurrentAction } from '../../../src/core/action.js';

// Minimal stand-ins for Playwright's event payloads: only the methods attach() calls.
const request = (url: string, method = 'GET', resourceType = 'fetch', errorText?: string) => ({
  url: () => url,
  method: () => method,
  resourceType: () => resourceType,
  failure: () => (errorText === undefined ? null : { errorText }),
});
const response = (url: string, status: number, resourceType = 'fetch', method = 'GET') => ({
  url: () => url,
  status: () => status,
  request: () => request(url, method, resourceType),
});
const consoleMsg = (type: string, text: string, url = '') => ({
  type: () => type,
  text: () => text,
  location: () => ({ url, lineNumber: 0, columnNumber: 0 }),
});

function fakePage(): { emitter: EventEmitter; page: Page } {
  const emitter = new EventEmitter();
  return { emitter, page: emitter as unknown as Page };
}

describe('attach', () => {
  it('starts empty', () => {
    const { page } = fakePage();
    expect(attach(page)).toEqual(emptyEvents());
  });

  it('keeps only responses with status >= 400, with method and resource type', () => {
    const { emitter, page } = fakePage();
    const events = attach(page);
    emitter.emit('response', response('http://x/ok', 200));
    emitter.emit('response', response('http://x/redirect', 302, 'document'));
    emitter.emit('response', response('http://x/api/reviews/2', 500));
    emitter.emit('response', response('http://x/about-us', 404, 'document'));
    emitter.emit('response', response('http://x/api/cart', 422, 'xhr', 'POST'));
    expect(events.responses).toEqual([
      { url: 'http://x/api/reviews/2', method: 'GET', status: 500, resourceType: 'fetch' },
      { url: 'http://x/about-us', method: 'GET', status: 404, resourceType: 'document' },
      { url: 'http://x/api/cart', method: 'POST', status: 422, resourceType: 'xhr' },
    ]);
  });

  it('records failed requests with their error text', () => {
    const { emitter, page } = fakePage();
    const events = attach(page);
    emitter.emit('requestfailed', request('http://x/api/a', 'GET', 'fetch', 'net::ERR_FAILED'));
    emitter.emit('requestfailed', request('http://x/img.png', 'GET', 'image'));
    expect(events.failedRequests).toEqual([
      { url: 'http://x/api/a', method: 'GET', resourceType: 'fetch', errorText: 'net::ERR_FAILED' },
      { url: 'http://x/img.png', method: 'GET', resourceType: 'image', errorText: 'unknown error' },
    ]);
  });

  it('keeps console errors only, with the location URL when there is one', () => {
    const { emitter, page } = fakePage();
    const events = attach(page);
    emitter.emit('console', consoleMsg('log', 'hello'));
    emitter.emit('console', consoleMsg('warning', 'careful'));
    emitter.emit('console', consoleMsg('error', 'Failed to load resource', 'http://x/api/a'));
    emitter.emit('console', consoleMsg('error', 'oops'));
    expect(events.consoleMessages).toEqual([
      { text: 'Failed to load resource', locationUrl: 'http://x/api/a' },
      { text: 'oops' },
    ]);
  });

  it('records page errors with name, message and stack', () => {
    const { emitter, page } = fakePage();
    const events = attach(page);
    const err = new TypeError("Cannot read properties of undefined (reading 'map')");
    emitter.emit('pageerror', err);
    expect(events.pageErrors).toEqual([
      { name: 'TypeError', message: err.message, stack: err.stack },
    ]);
  });

  it('tags each event with the action in progress at the time it happened', () => {
    const { emitter, page } = fakePage();
    const events = attach(page);
    emitter.emit('response', response('http://x/api/load', 500));
    setCurrentAction(page, 'tab: Orders');
    emitter.emit('response', response('http://x/api/orders', 500));
    emitter.emit('pageerror', new Error('during click'));
    emitter.emit('console', consoleMsg('error', 'click error'));
    emitter.emit('requestfailed', request('http://x/api/b', 'GET', 'xhr', 'net::ERR_FAILED'));
    setCurrentAction(page, undefined);
    emitter.emit('pageerror', new Error('after'));
    expect(events.responses.map((r) => r.action)).toEqual([undefined, 'tab: Orders']);
    expect(events.pageErrors.map((e) => e.action)).toEqual(['tab: Orders', undefined]);
    expect(events.consoleMessages[0]?.action).toBe('tab: Orders');
    expect(events.failedRequests[0]?.action).toBe('tab: Orders');
    expect('action' in events.responses[0]!).toBe(false);
  });

  it('produces plain JSON (round-trips unchanged)', () => {
    const { emitter, page } = fakePage();
    const events = attach(page);
    emitter.emit('response', response('http://x/a', 500));
    emitter.emit('console', consoleMsg('error', 'e', 'http://x/a'));
    expect(JSON.parse(JSON.stringify(events))).toEqual(events);
  });
});
