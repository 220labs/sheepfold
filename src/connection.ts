// How the list's link to spacesheep is doing. Pure: never imports `vscode`, and the caller passes
// the clock, so the whole state machine is tested without an editor.
//
// The rule that shapes everything here: a failed run is news about the link, never about the
// sessions. Until 0.11.0 a failure emptied the list, so one dropped request swapped the rows for an
// error page and the next good one swapped them back. Now the rows stay, and only this says so.
//
// A lone failure shows nothing and is retried in seconds (a laptop waking up fails its first run),
// so a link that flaps never flickers the indicator.

import { relativeTime } from './model';

export type Link = 'unknown' | 'online' | 'reconnecting' | 'offline';
export type FailureKind = 'network' | 'auth' | 'other';

export interface Failure {
  kind: FailureKind;
  /** The CLI's words, for the tooltip and the error screen's small print. */
  reason: string;
}

/** Failures in a row that show nothing at all. */
const BLIPS = 1;
/** Offline after this many in a row, or this long since the first, whichever comes first. */
const OFFLINE_AFTER = 4;
const OFFLINE_AFTER_MS = 60_000;
/** Seconds to the next try after the first, second and third failure; then the normal interval. */
const RETRY_SECONDS = [3, 5, 10];
/** A longer gap between failures is a machine that slept: the offline clock starts again. */
const STREAK_GAP_MS = 120_000;

/** The CLI's own exit code for "not signed in" (bin/spacesheep.js, `EAUTH`). */
const EXIT_AUTH = 3;

const NETWORK =
  /fetch failed|timed? ?out|ETIMEDOUT|ECONN|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket|network|could not reach|\b50[0234]\b/i;
const AUTH = /not signed in|unauthori[sz]ed|forbidden|\b40[13]\b/i;

/**
 * What a failed run means. `exit` and `killed` are `execFile`'s: a run killed for taking too long
 * has no stderr, and is the network's doing far more often than the CLI's.
 */
export function readFailure(text: string, exit?: number | string | null, killed?: boolean): Failure {
  // The CLI opens its errors with a cross; the panel draws its own.
  const reason = text.replace(/^\s*✗\s*/, '').trim() || 'no reason given';
  // The exit code, when there is one: the CLI exits 1 for a proxy's 401 and says so in words that
  // hold the number, and `spacesheep login` cannot mend that. The words are for a killed run.
  if (typeof exit === 'number' ? exit === EXIT_AUTH : AUTH.test(reason)) return { kind: 'auth', reason };
  if (killed || NETWORK.test(reason)) return { kind: 'network', reason: killed ? 'the CLI took too long to answer' : reason };
  return { kind: 'other', reason };
}

export class Connection {
  private failures = 0;
  private firstAt = 0;
  private lastAt = 0;
  private connected = false;
  private heardAt: number | null = null;
  failure: Failure | null = null;
  /** The rows are the saved copy, and no run has answered in this window. */
  fromCopy = false;

  succeeded(now: number): void {
    this.failures = 0;
    this.failure = null;
    this.connected = true;
    this.fromCopy = false;
    this.heardAt = now;
  }

  failed(failure: Failure, now: number): void {
    if (this.failures === 0 || now - this.lastAt > STREAK_GAP_MS) this.firstAt = now;
    this.failures++;
    this.lastAt = now;
    this.failure = failure;
  }

  /** The list came from the last good run's copy: it dates the rows, and proves nothing about now. */
  restored(at: number): void {
    this.heardAt = at;
    this.fromCopy = true;
  }

  /** A run has answered in this window, so its list, even an empty one, beats any saved copy. */
  get everConnected(): boolean {
    return this.connected;
  }

  /** The rows on screen may no longer be true. */
  get stale(): boolean {
    return this.fromCopy || this.link === 'offline';
  }

  /** The last run failed. */
  get failing(): boolean {
    return this.failures > 0;
  }

  /** Failing for longer than a blip: the only time anything on screen may say so. */
  get noticed(): boolean {
    return this.failures > BLIPS;
  }

  get link(): Link {
    if (!this.noticed) return this.connected ? 'online' : 'unknown';
    // No retry mends a signed-out CLI, so there is nothing to wait for.
    if (this.failure?.kind === 'auth') return 'offline';
    return this.failures >= OFFLINE_AFTER || this.lastAt - this.firstAt >= OFFLINE_AFTER_MS ? 'offline' : 'reconnecting';
  }

  /** Seconds to the next run, given the normal interval. */
  retrySeconds(normal: number): number {
    // A first failure is retried fast whatever it says: until a second, the view shows nothing.
    if (!this.failing || (this.noticed && this.failure?.kind === 'auth')) return normal;
    return Math.min(normal, RETRY_SECONDS[this.failures - 1] ?? normal);
  }

  /** The indicator's tooltip. */
  get title(): string {
    const link = this.link;
    if (link === 'online') return 'Online';
    if (link === 'unknown') return '';
    if (this.failure?.kind === 'auth') return 'Not signed in to spacesheep. Click to try again.';
    const why = this.failure ? ` (${this.failure.reason})` : '';
    return link === 'reconnecting' ? `Reconnecting to spacesheep${why}` : `Offline${why}. Click to try again.`;
  }

  /** The line over rows that are going stale; null while they are not. */
  staleLine(now: number): string | null {
    if (!this.stale) return null;
    const heard = this.heardAt === null ? null : `Last heard ${heardAgo(this.heardAt, now)}`;
    if (this.failure?.kind !== 'auth') return heard;
    return heard ? `Not signed in · ${heard.toLowerCase()}` : 'Not signed in';
  }
}

/**
 * The line over the list after a retry someone asked for failed: when, and what came back; null
 * when none failed or the link answers again.
 */
export function triedLine(triedAt: number | null, connection: Connection, now: number): string | null {
  if (triedAt === null || !connection.failing) return null;
  const why = connection.failure?.reason ?? 'no answer';
  return `Tried ${heardAgo(triedAt, now)}: ${why.length > 90 ? `${why.slice(0, 89)}…` : why}`;
}

function heardAgo(at: number, now: number): string {
  const t = relativeTime(at, now);
  return t === 'now' ? 'just now' : t === 'yesterday' ? t : `${t} ago`;
}
