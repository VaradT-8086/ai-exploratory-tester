import type { ConsoleMessage, Page, Request, Response } from 'playwright';
import { currentAction } from '../core/action.js';

/** A response with status ≥ 400 (any resource type). */
export interface ResponseEvent {
  url: string;
  method: string;
  status: number;
  resourceType: string;
  /** The crawler action in progress (`'menu: More'`); absent when the page load caused it. */
  action?: string;
}

/** A request that never got a response (network error, abort, blocked). */
export interface FailedRequestEvent {
  url: string;
  method: string;
  resourceType: string;
  errorText: string;
  action?: string;
}

/** A console message of type `error`. */
export interface ConsoleEvent {
  text: string;
  /** URL the browser attributes the message to (for "Failed to load resource" it's the resource). */
  locationUrl?: string;
  action?: string;
}

/** An uncaught exception or unhandled rejection (`pageerror`). */
export interface PageErrorEvent {
  name: string;
  message: string;
  stack?: string;
  action?: string;
}

/**
 * Raw browser events of one page visit, as plain JSON so the checks are pure functions that can
 * be tested against recorded fixtures.
 */
export interface PageEvents {
  responses: ResponseEvent[];
  failedRequests: FailedRequestEvent[];
  consoleMessages: ConsoleEvent[];
  pageErrors: PageErrorEvent[];
  /** URLs the browser's host rule stopped (local-only scopes): not failures of the app. Optional,
   *  so event buffers recorded before it existed (test fixtures) stay valid. */
  blocked?: string[];
}

/** An empty event buffer. */
export function emptyEvents(): PageEvents {
  return { responses: [], failedRequests: [], consoleMessages: [], pageErrors: [], blocked: [] };
}

/** `currentAction(page)` at the moment of an event, as an optional field. */
function actionAt(page: Page): { action?: string } {
  const action = currentAction(page);
  return action === undefined ? {} : { action };
}

/**
 * Attach the `response`, `requestfailed`, `console` and `pageerror` listeners to a page. Call it
 * before `goto`, so errors during the load itself are caught. The returned buffer fills as the
 * visit goes on (including the crawler's interactions); each event carries the action in progress.
 */
export function attach(
  page: Page,
  isBlocked: (url: string, errorText: string) => boolean = () => false,
): PageEvents {
  const events = emptyEvents();

  page.on('response', (res: Response) => {
    const status = res.status();
    if (status < 400) return;
    const req = res.request();
    events.responses.push({
      url: res.url(),
      method: req.method(),
      status,
      resourceType: req.resourceType(),
      ...actionAt(page),
    });
  });

  page.on('requestfailed', (req: Request) => {
    const errorText = req.failure()?.errorText ?? 'unknown error';
    if (isBlocked(req.url(), errorText)) {
      (events.blocked ??= []).push(req.url());
      return;
    }
    events.failedRequests.push({
      url: req.url(),
      method: req.method(),
      resourceType: req.resourceType(),
      errorText,
      ...actionAt(page),
    });
  });

  page.on('console', (msg: ConsoleMessage) => {
    if (msg.type() !== 'error') return;
    const locationUrl = msg.location().url;
    events.consoleMessages.push({
      text: msg.text(),
      ...(locationUrl ? { locationUrl } : {}),
      ...actionAt(page),
    });
  });

  page.on('pageerror', (err: Error) => {
    events.pageErrors.push({
      name: err.name || 'Error',
      message: err.message,
      ...(err.stack ? { stack: err.stack } : {}),
      ...actionAt(page),
    });
  });

  return events;
}
