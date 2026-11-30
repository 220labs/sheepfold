// Which pages of `spacesheep sessions list` one refresh reads, and how they become one list.
// Never imports `vscode`, so `node --test` covers it with a stub CLI.
//
// The plain page is the newest 100 sessions of every harness (the CLI caps `--limit` at 100, and
// Sheepfold never pages). On a busy Claude Code day that page is nearly all Claude: Codex and
// Antigravity rows from the morning fall off it and leave the view (seen 2026-11-07: no Codex row
// at all). So each non-Claude harness also gets a short page of its own, read at the same time on
// the same timer, and the pages are merged by session id.

import * as path from 'node:path';

/**
 * An empty doors table, handed to every CLI call as `SPACESHEEP_DOORS_FILE` (a variable the CLI
 * documents in its --help). Since spacesheep 1.36 the CLI runs a command from the server's table
 * (`/v1/doors.json`) once an entry there `replaces` it; from 2026-11-25 the table replaces
 * `sessions list` and `sessions get`, and the new call prints YAML and has no state, folder, repo
 * or model. Sheepfold then read "not JSON" and went offline, on and off as the table changed. An
 * empty table runs the CLI's own commands, whose JSON Sheepfold reads. Drop this once a table
 * call carries those fields and Sheepfold reads it; until then a retired old command fails loudly
 * on the error screen, never silently.
 */
export const NO_DOORS_FILE = path.join(__dirname, '..', 'resources', 'no-doors.json');

/** The environment for a CLI call: the caller's, with the empty doors table unless one is set. */
export function cliEnv(base: NodeJS.ProcessEnv, doorsFile: string = NO_DOORS_FILE): NodeJS.ProcessEnv {
  return { ...base, SPACESHEEP_DOORS_FILE: base.SPACESHEEP_DOORS_FILE || doorsFile };
}

/** The CLI's own cap on `--limit`. */
export const PAGE_LIMIT = 100;

/** Rows read per extra source: enough to keep a day's work in view, small enough to cost little. */
export const SOURCE_LIMIT = 20;

/**
 * The harnesses read on their own besides the plain page. A new harness is one line here; a
 * source the CLI does not know answers an empty list (spacesheep 1.31, probed 2026-11-07), so a
 * name ahead of the CLI costs nothing. Names must match the CLI's `/^[a-z][a-z-]{1,22}$/`.
 */
export const EXTRA_SOURCES: readonly string[] = ['codex', 'antigravity'];

/**
 * An extra source's call gives up sooner than the plain page's 20 s: all three run at once and the
 * refresh waits for the slowest, so a slow optional page should not hold back the rows.
 */
export const SOURCE_TIMEOUT_MS = 8_000;

/**
 * How long a source's last good page may stand in for a failing read. Longer, and a session
 * answered meanwhile could come back as needing you once it falls off the plain page.
 */
export const KEPT_MS = 5 * 60_000;

export interface KeptPage {
  text: string;
  /** When it was read, Unix ms. */
  at: number;
}

export function plainArgs(): string[] {
  return ['sessions', 'list', '--limit', String(PAGE_LIMIT)];
}

export function sourceArgs(source: string): string[] {
  return ['sessions', 'list', '--source', source, '--limit', String(SOURCE_LIMIT)];
}

export interface SourceFailure {
  source: string;
  message: string;
  /** A kept page stood in for this read; false when only the plain page's rows of it remain. */
  kept: boolean;
}

/**
 * Read the plain page and every extra source at once. The plain page's failure is the refresh's
 * (its error is thrown as `run` gave it, so a missing CLI still reads as one, and `kept` is left
 * alone). An extra source that fails costs at most its rows beyond the plain page: its last good
 * page, from `kept`, stands in for up to `KEPT_MS`, as a failed refresh keeps the rows
 * (src/connection.ts); with none, only the plain page's rows of it show. The failure is returned
 * for the log. `kept` holds each source's last good page across refreshes;
 * the caller owns it, and clears it when it knows the rows may be someone else's (a new CLI, a
 * sign-out); a sign-in over a working key is not seen, and costs at most `KEPT_MS` of old rows.
 */
export async function readPages(
  run: (args: string[], timeoutMs?: number) => Promise<string>,
  kept: Map<string, KeptPage> = new Map(),
  opts: { now?: number; sources?: readonly string[] } = {},
): Promise<{ text: string; failures: SourceFailure[] }> {
  const sources = opts.sources ?? EXTRA_SOURCES;
  const [plain, ...extras] = await Promise.allSettled([
    run(plainArgs()),
    ...sources.map((s) => run(sourceArgs(s), SOURCE_TIMEOUT_MS)),
  ]);
  if (plain.status === 'rejected') throw plain.reason;
  const now = opts.now ?? Date.now();
  const failures: SourceFailure[] = [];
  const pages: string[] = [];
  extras.forEach((r, i) => {
    const source = sources[i];
    const ok = r.status === 'fulfilled' && listOf(r.value) !== null;
    if (ok) kept.set(source, { text: r.value, at: now });
    const page = kept.get(source);
    if (page && now - page.at > KEPT_MS) kept.delete(source);
    else if (page) pages.push(page.text);
    if (!ok) failures.push({ source, message: failureText(r), kept: kept.has(source) });
  });
  return { text: mergePages(plain.value, pages), failures };
}

/** Why a read failed, in words: a killed run (runCli's timeout) says so, as its message does not. */
function failureText(r: PromiseSettledResult<string>): string {
  if (r.status === 'fulfilled') return 'not a session list';
  const e = r.reason as (Error & { killed?: boolean }) | undefined;
  if (e?.killed) return `no answer in ${SOURCE_TIMEOUT_MS / 1000} s`;
  return e instanceof Error ? e.message : String(e);
}

type Root = Record<string, unknown> & { sessions: unknown[] };

function listOf(text: string): Root | null {
  try {
    const data: unknown = JSON.parse(text);
    if (data && typeof data === 'object' && Array.isArray((data as Root).sessions)) return data as Root;
  } catch {
    // not JSON: the caller decides what that means
  }
  return null;
}

function idOf(row: unknown): string | null {
  const id = row && typeof row === 'object' ? (row as { session_id?: unknown }).session_id : null;
  return typeof id === 'string' && id !== '' ? id : null;
}

function lastAt(row: unknown): number {
  const t = row && typeof row === 'object' ? (row as { last_at?: unknown }).last_at : null;
  return typeof t === 'number' && Number.isFinite(t) ? t : -Infinity;
}

/**
 * The plain page with the extra pages' rows merged in: one row per session id (the one heard from
 * last, the plain page's on a tie), newest first. The plain page's `now` and `next_offset` stand,
 * as they describe the list the search covers. A plain page that is not a session list comes back
 * as it was, for `parseSessions` to refuse as before; an extra page that is not one is skipped.
 */
export function mergePages(plain: string, extras: readonly string[]): string {
  const root = listOf(plain);
  const pages = extras.map(listOf).filter((p): p is Root => p !== null && p.sessions.length > 0);
  if (!root || pages.length === 0) return plain;
  const rows = [...root.sessions];
  const at = new Map<string, number>();
  rows.forEach((r, i) => {
    const id = idOf(r);
    if (id !== null && !at.has(id)) at.set(id, i);
  });
  for (const page of pages) {
    for (const r of page.sessions) {
      const id = idOf(r);
      if (id === null) continue; // nothing to open without an id
      const i = at.get(id);
      if (i === undefined) {
        at.set(id, rows.length);
        rows.push(r);
      } else if (lastAt(r) > lastAt(rows[i])) {
        rows[i] = r;
      }
    }
  }
  // Stable: rows heard at the same moment keep the plain page's order.
  const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => order(lastAt(b.r) - lastAt(a.r)) || a.i - b.i);
  return JSON.stringify({ ...root, sessions: sorted.map((x) => x.r) });
}

/** Two rows with no time give NaN; they keep their order. */
function order(d: number): number {
  return Number.isNaN(d) ? 0 : d;
}
