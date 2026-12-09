import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

export const CRAWLER_FIXTURES = path.resolve(import.meta.dirname, '../fixtures/crawler');

export interface Site {
  url: string;
  /** POST paths received, in order (lets tests prove a destructive button was never clicked). */
  posts: string[];
  /** Every request as `<host without port> <path>`, in order (proves which hosts were reached). */
  requests: string[];
  stop(): Promise<void>;
}

/**
 * Serve a folder of fixture pages on localhost (free port). `/` → `index.html`, `/a/b` →
 * `a/b.html`, `/robots.txt` → `robots.txt`. Any POST is recorded and answered with `{}`.
 * `statuses` maps a path to a fixed status code (JSON body), e.g. `{ '/api/boom': 500 }`.
 * `redirects` maps a path to a 302 `Location`; `{port}` in it becomes the server's port.
 */
export async function startSite(
  dir = CRAWLER_FIXTURES,
  statuses: Record<string, number> = {},
  redirects: Record<string, string> = {},
): Promise<Site> {
  const posts: string[] = [];
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://x');
    requests.push(`${(req.headers.host ?? '').replace(/:\d+$/, '')} ${pathname}`);
    const to = redirects[pathname];
    if (to !== undefined) {
      res.writeHead(302, { location: to.replace('{port}', String(port)) }).end();
      return;
    }
    const fixed = statuses[pathname];
    if (fixed !== undefined) {
      res.writeHead(fixed, { 'content-type': 'application/json' }).end('{"error":"fixed"}');
      return;
    }
    if (req.method === 'POST') {
      posts.push(pathname);
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      return;
    }
    const file =
      pathname === '/'
        ? 'index.html'
        : path.extname(pathname)
          ? pathname.slice(1)
          : `${pathname.slice(1)}.html`;
    const full = path.resolve(dir, file);
    if (!full.startsWith(dir + path.sep)) {
      res.writeHead(400).end();
      return;
    }
    readFile(full)
      .then((body) => {
        const type = file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/plain';
        res.writeHead(200, { 'content-type': type }).end(body);
      })
      .catch(() => res.writeHead(404, { 'content-type': 'text/html' }).end('<h1>Not found</h1>'));
  });
  let port = 0;
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  port = (server.address() as AddressInfo).port;
  return {
    url: `http://localhost:${port}`,
    posts,
    requests,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
