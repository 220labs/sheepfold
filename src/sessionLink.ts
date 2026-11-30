// A session named in one clickable line, shaped like a pull-request link:
//
//   [<title>](<link>) · <id8> · <machine>
//
// and the way a click on that link gets back to Sheepfold. Never imports `vscode`, so `node --test`
// covers all of it.
//
// Why the link is a localhost URL and not `vscode://220labs.sheepfold/open?id=…` itself (probed on
// Claude Code 2.1.325 in VS Code 1.146, 2026-11-21; docs/session-links-2026-11-21.md): the Claude
// Code chat renders Markdown with react-markdown's default URL filter, which keeps http(s), mailto,
// irc(s) and xmpp and blanks every other scheme, so a `vscode://` link arrives with no href. An http
// link survives, and VS Code opens it. VS Code's hook for catching such a link inside the editor
// (`window.registerExternalUriOpener`) is a proposed API, closed to an extension in the stores. So
// Sheepfold serves one route on localhost while it runs (src/linkServer.ts) that redirects to its
// own URI handler, and VS Code hands that URI to the window last in front: the one the click came
// from.

import { expandHome, normPath, parseSessions } from './model';
import type { Session, TranscriptInfo } from './model';

/** The extension's id, as a `vscode://` URI names it. */
export const EXTENSION_ID = '220labs.sheepfold';

/**
 * Where the link server listens unless `sheepfold.linkPort` says otherwise: one above the
 * spacesheep mirror's default 4280. A link carries its port, so the CLI and every machine that
 * reads its lines must agree on it; a fixed default is what makes that true with no setup.
 */
export const DEFAULT_LINK_PORT = 4281;

/** What the link server answers on `/ping`, so a caller can tell it from anything else on the port. */
export const PING_NAME = 'sheepfold-link';

/** The path a link opens on the link server, and the one the URI handler takes. */
const HOP_PATH = '/session/';
export const HANDLER_PATH = '/open';

/**
 * A session id as any harness writes it (a UUID, a Codex thread id): letters, digits, `-`, `_`,
 * at least 8 long, the shortest prefix a ref takes, so the server, the handler and the parser agree.
 */
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;
/** A source name as the spacesheep CLI takes it (`claude-code`, `codex`). */
const SOURCE = /^[a-z][a-z-]{1,22}$/;
/** A whole UUID, the shape `spacesheep sessions get` and a transcript's file name take. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SessionRef {
  /** The id as given, or its first characters: matched as a prefix when it is not whole. */
  id: string;
  source: string | null;
  /** A whole UUID: it can be looked up by itself, not only matched in a list. */
  whole: boolean;
}

/**
 * What a person or an agent writes to name a session: `<uuid>`, `<source>:<uuid>` (the
 * `spacesheep sessions list` form), the first 8 characters of either, or a link this module made.
 * Null for anything else; nothing here ever reaches a shell, a URL or a path unchecked.
 */
export function parseSessionRef(text: string): SessionRef | null {
  let t = text.trim();
  const fromLink = idFromLink(t);
  if (fromLink) t = fromLink;
  let source: string | null = null;
  const colon = t.indexOf(':');
  if (colon > 0) {
    source = t.slice(0, colon);
    t = t.slice(colon + 1);
    if (!SOURCE.test(source)) return null;
  }
  if (!ID.test(t)) return null;
  // A UUID names the same session in either case; transcripts and the CLI keep it lower-case.
  const whole = UUID.test(t);
  return { id: whole ? t.toLowerCase() : t, source, whole };
}

/** The id inside a hop link or a handler URI, else null. */
function idFromLink(text: string): string | null {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return null;
  try {
    const u = new URL(text);
    const withSource = (id: string | null) => {
      const source = linkSource(u.search);
      return id && source ? `${source}:${id}` : id;
    };
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      // A session's spacesheep page, on the site or the mirror: `/sessions/<source>/<id>`.
      const page = /^\/sessions\/([^/]+)\/([^/]+)\/?$/.exec(u.pathname);
      if (page) return `${decodeURIComponent(page[1])}:${decodeURIComponent(page[2])}`;
      return withSource(hopId(u.pathname));
    }
    if (u.hostname.toLowerCase() === EXTENSION_ID && u.pathname === HANDLER_PATH) return withSource(handlerId(u.search));
  } catch {
    // not a URL after all
  }
  return null;
}

/**
 * `http://127.0.0.1:<port>/session/<id>`: what the line links to. The address, not `localhost`,
 * because the server listens on IPv4 loopback only, and a browser may try `::1` for `localhost`.
 */
export function hopUrl(id: string, port: number = DEFAULT_LINK_PORT, source: string | null = null): string {
  return `http://127.0.0.1:${port}${HOP_PATH}${encodeURIComponent(id)}${sourceQuery(source, '?')}`;
}

/**
 * A link names its harness when it is not Claude Code's (a Codex session's page is under
 * `/sessions/codex/`); none means Claude Code's, or not known.
 */
function sourceQuery(source: string | null, sep: '?' | '&'): string {
  return source && source !== 'claude-code' && SOURCE.test(source) ? `${sep}source=${source}` : '';
}

/** The `source` a hop link's or a handler URI's query names, checked; else null. */
export function linkSource(query: string): string | null {
  const s = new URLSearchParams(query.replace(/^\?/, '')).get('source');
  return s !== null && SOURCE.test(s) ? s : null;
}

/** The id a request path names (`/session/<id>`), or null: a path the server answers 404. */
export function hopId(pathname: string): string | null {
  if (!pathname.startsWith(HOP_PATH)) return null;
  let id: string;
  try {
    id = decodeURIComponent(pathname.slice(HOP_PATH.length));
  } catch {
    return null;
  }
  return ID.test(id) ? id : null;
}

/** `<scheme>://220labs.sheepfold/open?id=<id>`: Sheepfold's own URI handler. */
export function handlerUri(scheme: string, id: string, source: string | null = null): string {
  return `${scheme}://${EXTENSION_ID}${HANDLER_PATH}?id=${encodeURIComponent(id)}${sourceQuery(source, '&')}`;
}

/** The id a handler URI's query names, or null. `query` with or without its `?`. */
export function handlerId(query: string): string | null {
  const id = new URLSearchParams(query.replace(/^\?/, '')).get('id');
  return id !== null && ID.test(id) ? id : null;
}

/**
 * The sessions a ref names in a list: the one with that id, else every one whose id starts with
 * it (a source, when given, must match too). More than one is the caller's to report.
 */
export function matchRef<T extends Pick<Session, 'sessionId' | 'source'>>(ref: SessionRef, sessions: readonly T[]): T[] {
  const fits = (s: T) => !ref.source || s.source === ref.source;
  const exact = sessions.filter((s) => s.sessionId === ref.id && fits(s));
  if (exact.length) return exact.slice(0, 1);
  const lower = ref.id.toLowerCase();
  return sessions.filter((s) => s.sessionId.toLowerCase().startsWith(lower) && fits(s));
}

/**
 * Text that cannot break out of a Markdown link's `[…]`: one line, with brackets, backslashes,
 * backticks and `<` escaped. A lone backtick would open a code span that runs on into the next
 * line's, swallowing both links; a `<` could open an autolink or tag inside this one.
 */
export function linkText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\[\]`<]/g, (c) => `\\${c}`);
}

/** Said in place of a title from a confidential scope. */
export const CONFIDENTIAL_TITLE = '(confidential scope)';
/** Said after a session spacesheep does not list: it has no page. */
export const NOT_ON_SPACESHEEP = 'not on spacesheep';
/** Said instead when spacesheep could not be asked: it may list it after all. */
export const NOT_REACHED = 'spacesheep not reached';

/**
 * Whether a folder is in a confidential scope: inside one of `confidential`. A folder nobody knows
 * is treated as confidential whenever any scope is (it might be in one); with none set, nothing is.
 */
export function isConfidential(
  cwd: string | null,
  confidential: readonly string[],
  home: string,
  ignoreCase: boolean = process.platform !== 'linux',
): boolean {
  if (confidential.length === 0) return false;
  if (!cwd) return true;
  // A gate, so it errs wide: case ignored where the file system ignores it (macOS, Windows), and
  // `/` holding everything.
  const norm = (p: string) => {
    const n = normPath(expandHome(p, home)).replace(/\/+$/, '');
    return ignoreCase ? n.toLowerCase() : n;
  };
  const c = norm(cwd);
  return confidential.some((f) => {
    const n = norm(f);
    return n === '' || c === n || c.startsWith(n + '/');
  });
}

/** The folders `SHEEPFOLD_CONFIDENTIAL` lists, split as PATH is (`:`, or `;` on Windows). */
export function confidentialFromEnv(value: string | undefined, delimiter: string): string[] {
  return (value ?? '')
    .split(delimiter)
    .map((p) => p.trim())
    .filter(Boolean);
}

export interface LineParts {
  /** The label Sheepfold's row would show (`sessionLabel`), or null when nothing names it. */
  title: string | null;
  id: string;
  machine: string | null;
  /** In a confidential scope: the title is never printed. */
  confidential: boolean;
  /** spacesheep lists it, so it has a page; null when spacesheep could not be asked. */
  onSpacesheep: boolean | null;
  /** The link; null prints the title as code, unlinked. */
  link: string | null;
}

/** `[<title>](<link>) · <id8> · <machine>`, then `· not on spacesheep` when it is not. */
export function formatLine(p: LineParts): string {
  const id8 = p.id.slice(0, 8);
  const title = p.confidential ? CONFIDENTIAL_TITLE : p.title?.trim() || id8;
  const head = p.link ? `[${linkText(title)}](${p.link})` : `\`${title.replace(/\s+/g, ' ').replace(/`/g, "'")}\``;
  // Escaped as a title is: a backtick in a machine name would open a code span too.
  const parts = [head, id8, (p.machine && linkText(p.machine)) || 'unknown machine'];
  if (p.onSpacesheep === false) parts.push(NOT_ON_SPACESHEEP);
  else if (p.onSpacesheep === null) parts.push(NOT_REACHED);
  return parts.join(' · ');
}

/**
 * The row a session would have if spacesheep listed it, from this machine's transcript alone: a
 * link to one the list lacks (a confidential scope's, kept off spacesheep) goes through `classify`
 * with it, so it is judged as its row would be.
 */
export function sessionFromTranscript(id: string, t: Pick<TranscriptInfo, 'cwd' | 'title'>): Session {
  return {
    source: 'claude-code',
    sessionId: id,
    machine: null, // this machine: `isLocal` counts a row with none as local
    cwd: t.cwd ?? null,
    repo: null,
    branch: null,
    model: null,
    effort: null,
    title: t.title ?? null,
    firstAsk: null,
    url: null,
    state: 'idle',
    lastAt: 0,
    lastTool: null,
    stale: false,
    background: null,
    outcome: null,
    turns: null,
    parentId: null,
    startedAt: 0,
    meta: [],
  };
}

/** What `spacesheep sessions get` said about one id. */
export type Lookup = { kind: 'found'; s: Session } | { kind: 'missing' } | { kind: 'failed'; why: string };

/**
 * Ask spacesheep for one session by its whole id, every source at once: found in any, or missing
 * only when every source answered "Session not found." (CLI 1.31: `{"error": …}`, exit 0). A run
 * that failed or said anything else is `failed`: spacesheep was not really asked.
 */
export async function findSession(
  run: (args: string[], timeoutMs?: number) => Promise<string>,
  id: string,
  sources: readonly string[],
): Promise<Lookup> {
  const one = async (source: string): Promise<Lookup> => {
    let text: string;
    try {
      text = await run(['sessions', 'get', id, '--source', source, '--limit', '1'], 10_000);
    } catch (e) {
      return { kind: 'failed', why: (e instanceof Error ? e.message : String(e)).split('\n')[0] };
    }
    try {
      const d = JSON.parse(text) as { session?: unknown; error?: unknown };
      if (d.session && typeof d.session === 'object') {
        const s = parseSessions(JSON.stringify({ sessions: [d.session] })).sessions[0];
        if (s) return { kind: 'found', s };
      }
      if (typeof d.error === 'string' && /not found/i.test(d.error)) return { kind: 'missing' };
      return { kind: 'failed', why: typeof d.error === 'string' ? d.error : 'no session in the answer' };
    } catch {
      return { kind: 'failed', why: 'the answer was not JSON' };
    }
  };
  const all = await Promise.all(sources.map(one));
  return all.find((l) => l.kind === 'found') ?? all.find((l) => l.kind === 'failed') ?? { kind: 'missing' };
}

/**
 * What a link's click says when it opens nothing: whether spacesheep has the session (false: it
 * said not; null: it could not be asked; `unasked`: a prefix, which it cannot be asked for) and what this machine's transcript allows (`classify`'s
 * kind, or null with no transcript here).
 */
export function unlistedMessage(
  short: string,
  spacesheep: boolean | null | 'unasked',
  c: { kind: string; folder?: string | null; cwdGone?: boolean } | null,
): string {
  const head =
    spacesheep === false
      ? `Session ${short} is not on spacesheep.`
      : spacesheep === 'unasked'
        ? `Session ${short} is not in Sheepfold's list, and only a whole id can be asked for.`
        : `Session ${short}: spacesheep was not reached.`;
  const why =
    c?.kind === 'otherFolder'
      ? `It ran in ${c.folder ?? 'a folder'} on this machine, which this window does not have open: open that folder to resume it.`
      : c?.kind === 'sdk'
        ? 'It ran through the Agent SDK, which Claude Code cannot open.'
        : c?.kind === 'empty'
          ? 'It never got a prompt.'
          : c?.kind === 'noTranscript' && c.cwdGone
            ? 'Its folder was removed.'
            : "Its transcript is not on this machine.";
  return `${head} ${why}`;
}
