// The hop a session link goes through (src/sessionLink.ts says why there is one): a server on
// localhost that answers `/session/<id>` with a redirect to Sheepfold's URI handler, and nothing
// else. It runs nothing itself, holds no state and reads no request body, so a page that makes a
// browser fetch it gets no further than a `vscode://` link on that page would. Node's http only,
// no `vscode`, so `node --test` starts it on a spare port.

import * as http from 'node:http';
import { PING_NAME, hopId, linkSource } from './sessionLink';

export interface LinkServerOptions {
  port: number;
  /** The URI the browser is sent on to for a session id (`handlerUri`). */
  target: (id: string, source: string | null) => string;
  /** Each request answered, for the log. */
  onHop?: (id: string) => void;
  /** Loopback only, unless a test says otherwise. */
  host?: string;
  /** An error once it listens (an accept that failed): reported, never thrown at the host. */
  onError?: (e: Error) => void;
}

export interface LinkServer {
  /** The port it listens on (the one asked for, or the one the OS gave for 0). */
  readonly port: number;
  close(): Promise<void>;
}

/** HTML-escape for the fallback page's one link. */
function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** The answer to one request: a redirect, the ping, or 404. Exported for the tests. */
export function answer(method: string | undefined, rawUrl: string | undefined, target: LinkServerOptions['target']) {
  if (method !== 'GET' && method !== 'HEAD') return { status: 405, headers: { Allow: 'GET, HEAD' }, body: '' };
  let pathname: string;
  let search: string;
  try {
    ({ pathname, search } = new URL(rawUrl ?? '/', 'http://localhost'));
  } catch {
    return { status: 400, headers: {}, body: '' };
  }
  if (pathname === '/ping') {
    return { status: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: PING_NAME }) };
  }
  const id = hopId(pathname);
  if (!id) return { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: 'No such session link.\n' };
  const to = target(id, linkSource(search));
  // A browser that does not follow a redirect to another scheme shows the page, and its link.
  const body = `<!doctype html><meta charset="utf-8"><title>Opening the session</title><p><a href="${esc(to)}">Open the session in VS Code</a></p>\n`;
  return {
    status: 302,
    headers: { Location: to, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
    body,
    id,
  };
}

/** Listen on `port`; rejects with the server's error (`EADDRINUSE` when another window holds it). */
export function startLinkServer(o: LinkServerOptions): Promise<LinkServer> {
  const server = http.createServer((req, res) => {
    const a = answer(req.method, req.url, o.target);
    res.writeHead(a.status, a.headers);
    res.end(req.method === 'HEAD' ? undefined : a.body);
    if ('id' in a && a.id) o.onHop?.(a.id);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, o.host ?? '127.0.0.1', () => {
      server.off('error', reject);
      server.on('error', (e) => o.onError?.(e));
      // Held connections would keep a closing window's port taken.
      server.keepAliveTimeout = 1000;
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : o.port;
      resolve({
        port,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}
