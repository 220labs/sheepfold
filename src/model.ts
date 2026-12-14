// Pure logic for Sheepfold: parsing the CLI's output, grouping, sorting, local/remote and URL
// building. Never imports `vscode`, so `node --test` covers it without an editor.

import { INJECTED_ASK, isLooker, parseJobName } from './jobs';
import { effortInModel, modelName } from './marks';

/**
 * A row's state. `waiting` is Sheepfold's, never the CLI's: an idle session with background tasks
 * still running (a CI check, a build it watches), which comes back on its own. It counts as active.
 */
export type State = 'needs_you' | 'working' | 'waiting' | 'idle' | 'done';

/**
 * How a finished session ended, where anything says. `finished` and `unfinished` are spacesheep's
 * digest (`done`: its summary of the transcript judged the work done, or not); `lost` is this
 * machine's word: a process this window saw running is gone with no end reported (it died or was
 * killed; a restart is not seen, as a new window knows no process from before). Nothing reports a clean exit apart from a kill, so there is no `killed`.
 */
export type Outcome = 'finished' | 'unfinished' | 'lost';

export interface Session {
  source: string | null;
  sessionId: string;
  machine: string | null;
  cwd: string | null;
  repo: string | null;
  branch: string | null;
  model: string | null;
  /** The session's effort (`high`, `xhigh`, …) when the CLI says, else read from a local transcript. */
  effort: string | null;
  title: string | null;
  firstAsk: string | null;
  url: string | null;
  state: State;
  lastAt: number;
  lastTool: string | null;
  stale: boolean;
  /**
   * Working, but not heard from for a while (`settleState`): most often inside one long command, a
   * build or a test run. Active, its mark held still.
   */
  quiet?: boolean;
  /** Background tasks still running at the last stop, as the CLI reports them; null when it does not say. */
  background: number | null;
  /** How a finished session ended; null while it runs or when nothing says. */
  outcome: Outcome | null;
  /** Number of turns the session has had; null when the CLI does not say. */
  turns: number | null;
  /** The session that started this one, as the CLI reports it (sessionpipe's `parent_id`). */
  parentId: string | null;
  /** When it started, Unix ms; 0 when the CLI does not say. */
  startedAt: number;
  /** Every other field the CLI sent, as label and value: what the hover shows and search reads. */
  meta: ReadonlyArray<readonly [string, string]>;
}

/** A cap-able list: the active rows, the inactive rows that are shown, and the "N more…" row. */
export interface Bucket {
  active: Session[];
  /** Inactive rows shown (newest first), after the cap. */
  inactive: Session[];
  /** Inactive rows the cap hides. */
  hidden: number;
  more: MoreRow | null;
}

export type MoreRow = { kind: 'more'; count: number } | { kind: 'fewer' };

export interface Group {
  key: string;
  /** Every visible row of the group, uncapped, in display order (state, then newest). */
  sessions: Session[];
  newest: number;
  /** Rows needing you or working (stale ones excluded). */
  activeCount: number;
  /** A group with no active row starts collapsed. */
  collapsed: boolean;
  description: string;
  /** The interactive rows. */
  interactive: Bucket;
  /** The dispatched rows, nested under one node; null when there are none. */
  dispatched: Bucket | null;
  /** The dispatched node starts expanded when any of its rows is active. */
  dispatchedExpanded: boolean;
  /**
   * Sessions nested under the session that started them, keyed by that session's id, sorted.
   * A nested row is in `sessions` (for the counts) but in no bucket.
   */
  children: ReadonlyMap<string, Session[]>;
}

export interface ListOptions {
  now: number;
  hideDoneAfterHours: number;
  /** Rows this returns true for are left out, so group counts and empty groups follow. */
  exclude?: (s: Session) => boolean;
  /** Inactive rows kept per group (and per dispatched node). Absent: no cap. */
  inactivePerGroup?: number;
  /** Show every inactive row whatever the cap. */
  showAllInactive?: boolean;
  /** Scope keys (`scopeKey`, `dispatchedScopeKey`) whose cap the user lifted. */
  expanded?: ReadonlySet<string>;
  /** Which rows are non-interactive (dispatched) sessions. */
  isDispatched?: (s: Session) => boolean;
  /** The id of the session that started this one (see `readChildLinks`), or null. */
  parentOf?: (s: Session) => string | null;
  /** Fold the sessions of one branch under the one that stands for it (`foldJobs`). */
  groupByBranch?: boolean;
  /** Whether `<verb>-<topic>` titles are read as a launcher's jobs (`readsJobNames`). */
  jobNames?: boolean;
}

export interface RemoteOptions {
  mirrorUrl: string;
  remoteSessionPath: string;
  /** The spacesheep web app; FALLBACK_BASE unless the CLI is pointed elsewhere. */
  siteOrigin?: string | null;
}

export const STATE_ORDER: readonly State[] = ['needs_you', 'working', 'waiting', 'idle', 'done'];

const STATE_LABEL: Record<State, string> = {
  needs_you: 'needs you',
  working: 'working',
  waiting: 'waiting',
  idle: 'idle',
  done: 'done',
};

export const FALLBACK_BASE = 'https://spacesheep.dev';

function str(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}

/** The CLI's four states; `waiting` is derived (`settleState`), never taken from the CLI. */
const CLI_STATES: readonly string[] = ['needs_you', 'working', 'idle', 'done'];

export function normalizeState(v: unknown): State {
  return typeof v === 'string' && CLI_STATES.includes(v) ? (v as State) : 'idle';
}

/** The record's fields `Session` holds by name; `metaFields` takes everything else. */
const NAMED_FIELDS: ReadonlySet<string> = new Set([
  'source', 'session_id', 'machine', 'cwd', 'repo', 'branch', 'model', 'effort', 'title', 'first_ask',
  'url', 'state', 'last_at', 'last_tool', 'stale', 'turns', 'parent_id', 'started_at', 'digest',
  'background',
]);

/** Digest fields that repeat a row's own or are only bookkeeping. */
const DIGEST_SKIP: ReadonlySet<string> = new Set(['emoji', 'at', 'model', 'turns', 'transcript_hash']);

const FIELD_WORDS: Record<string, string> = { prs: 'PRs', ssh: 'SSH', id: 'ID' };

/** `agent_version` → `Agent version`. */
function fieldLabel(key: string): string {
  const words = key.split('_').filter(Boolean).map((w) => FIELD_WORDS[w] ?? w);
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A field's value as text: a string, a number, a list of those, `yes` for true; else null. */
function fieldText(v: unknown): string | null {
  if (typeof v === 'string') return v.trim() === '' ? null : v;
  if (typeof v === 'number') return Number.isFinite(v) && v !== 0 ? String(v) : null;
  if (v === true) return 'yes';
  if (Array.isArray(v)) {
    const parts = v.map(fieldText).filter((p): p is string => p !== null);
    return parts.length ? parts.join(', ') : null;
  }
  return null;
}

/**
 * Every field of a record that `Session` does not name, so a field the CLI adds tomorrow is
 * searched and shown without a change here. A `*_at` is a clock reading, kept out; the digest is
 * JSON in a string, opened up.
 */
function metaFields(r: Record<string, unknown>): Array<readonly [string, string]> {
  const out: Array<readonly [string, string]> = [];
  if (typeof r.digest === 'string') {
    let digest: unknown = null;
    try {
      digest = JSON.parse(r.digest);
    } catch {
      out.push(['Digest', r.digest]); // not JSON: still text worth finding
    }
    if (digest && typeof digest === 'object') {
      for (const [k, v] of Object.entries(digest as Record<string, unknown>)) {
        const text = DIGEST_SKIP.has(k) ? null : fieldText(v);
        if (text !== null) out.push([fieldLabel(k), text]);
      }
    }
  }
  for (const [k, v] of Object.entries(r)) {
    if (NAMED_FIELDS.has(k) || k.endsWith('_at')) continue;
    const text = fieldText(v);
    if (text !== null) out.push([fieldLabel(k), text]);
  }
  return out;
}

/** Parse `spacesheep sessions list` output. Throws a short Error on bad JSON or shape. */
export function parseSessions(text: string): { sessions: Session[]; now: number | null; more: boolean } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('the spacesheep CLI did not return JSON');
  }
  const root = data as { sessions?: unknown; now?: unknown; next_offset?: unknown } | null;
  if (!root || typeof root !== 'object' || !Array.isArray(root.sessions)) {
    throw new Error('the spacesheep CLI output has no "sessions" list');
  }
  const now = typeof root.now === 'number' && Number.isFinite(root.now) ? root.now : null;
  const sessions: Session[] = [];
  for (const raw of root.sessions) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const sessionId = str(r.session_id);
    if (!sessionId) continue; // nothing to open without an id
    const session: Session = {
      source: str(r.source),
      sessionId,
      machine: str(r.machine),
      cwd: str(r.cwd),
      repo: str(r.repo),
      branch: str(r.branch),
      model: str(r.model),
      effort: str(r.effort) ?? effortInModel(str(r.model)),
      title: str(r.title),
      firstAsk: str(r.first_ask),
      url: str(r.url),
      state: normalizeState(r.state),
      lastAt: typeof r.last_at === 'number' && Number.isFinite(r.last_at) ? r.last_at : 0,
      lastTool: str(r.last_tool),
      stale: r.stale === true,
      background: typeof r.background === 'number' && Number.isFinite(r.background) ? r.background : null,
      outcome: null,
      turns: typeof r.turns === 'number' && Number.isFinite(r.turns) ? r.turns : null,
      parentId: str(r.parent_id),
      startedAt: typeof r.started_at === 'number' && Number.isFinite(r.started_at) ? r.started_at : 0,
      meta: metaFields(r),
    };
    settleState(session, r.digest, now);
    sessions.push(session);
  }
  return { sessions, now, more: typeof root.next_offset === 'number' };
}

/**
 * What the CLI's fields mean together: an idle session with background tasks running is waiting,
 * and a finished one takes its digest's verdict as its outcome. In place.
 * A working one spacesheep calls stale is quiet for `QUIET_MAX_MS`, and idle only after: spacesheep
 * says stale after some twenty minutes without an event, which one long command passes easily. On
 * 2026-12-12 half of one fleet's running builds read idle for it.
 * Waiting lapses to idle after `WAITING_MAX_MS` of silence: the count is the session's last word,
 * and a session on a machine that died never says another (with no clock, it does not lapse).
 */
export function settleState(s: Session, digest: unknown, now: number | null = null): void {
  if (s.state === 'working' && s.stale && now !== null && now - s.lastAt < QUIET_MAX_MS) {
    s.stale = false;
    s.quiet = true;
  }
  if (s.state === 'idle' && (s.background ?? 0) > 0 && (now === null || now - s.lastAt < WAITING_MAX_MS)) s.state = 'waiting';
  if (s.state !== 'done' || typeof digest !== 'string') return;
  try {
    const d = JSON.parse(digest) as { done?: unknown } | null;
    if (d && d.done === true) s.outcome = 'finished';
    else if (d && d.done === false) s.outcome = 'unfinished';
  } catch {
    // not JSON: no verdict
  }
}

/**
 * One local Claude Code process, as Claude Code registers it in `<config>/sessions/<pid>.json`:
 * its session and its own word on whether a turn is running.
 */
export interface LiveSession {
  status: 'busy' | 'idle' | 'waiting' | null;
  /** The registry it is listed in, by real path. */
  registry: string;
}

/** One read of this machine's registries (`readLiveSessions`): who runs, and which registries were read. */
export interface LiveSessions {
  sessions: ReadonlyMap<string, LiveSession>;
  registries: ReadonlySet<string>;
}

/** Silent this long before a missing process counts: a session registers as it starts, but not before. */
export const LOST_GRACE_MS = 2 * 60_000;

/** How long a working session may say nothing before it reads idle. */
export const QUIET_MAX_MS = 3 * 60 * 60_000;

/** How long an idle session's background count keeps it waiting without a word from it. */
export const WAITING_MAX_MS = 6 * 60 * 60_000;

/**
 * What one window has learnt from the registry across refreshes: the sessions it saw with a
 * running process, and the ones it then saw lose it (each with the `lastAt` it had at that verdict).
 */
export interface LivenessMemory {
  /** Each session seen with a running process, and the registry it was listed in. */
  seen: Map<string, string>;
  lost: Map<string, number>;
}

export function newLivenessMemory(): LivenessMemory {
  return { seen: new Map(), lost: new Map() };
}

/**
 * This machine's processes over what spacesheep last heard, for this machine's Claude Code rows.
 * `live` is every registered session with a running process and the registries read; null when
 * nothing could be read this time, which says nothing new.
 * - A row is judged lost only once this window saw it live and then saw it gone from that same
 *   registry, read this time, silent past the grace: absence alone proves nothing, as a session may be registered in a config folder
 *   Sheepfold does not read (another `CLAUDE_CONFIG_DIR`, a launcher's own profile), run a Claude
 *   Code that keeps no registry, or belong to another user of the machine.
 * - The verdict sticks (`memory.lost`), registry or not, until spacesheep hears from the session
 *   again. It is then judged afresh against the registry it was seen in, at once where that
 *   registry was read this time (no grace): a hook event queued while it ran (sessionpipe's outbox retries) can land after
 *   the process was killed, and must not bring an ended session back as idle for the window's life.
 *   The trade (D1-A, 2026-11-29): a session resumed under a registry Sheepfold does not read reads
 *   lost again at once (its old registry was read and lacks it); all login folders share one registry where this was decided.
 * - A row spacesheep thinks went silent mid-turn (stale) takes Claude Code's own status, so a
 *   session whose Stop was missed reads idle, and one in a long tool reads working.
 * Never touches another machine's rows, a finished row, or one in a harness that does not register.
 * Updates `memory` in place.
 */
export function applyLiveness(
  sessions: Session[],
  live: LiveSessions | null,
  isHere: (s: Session) => boolean,
  now: number,
  memory: LivenessMemory,
): Session[] {
  if (live) {
    for (const [id, proc] of live.sessions) {
      memory.seen.set(id, proc.registry);
      memory.lost.delete(id);
    }
  }
  if (!live && memory.lost.size === 0) return sessions;
  const lostRow = (s: Session): Session => ({ ...s, state: 'done', stale: false, quiet: false, outcome: 'lost' });
  return sessions.map((s) => {
    if (s.state === 'done' || s.source !== 'claude-code' || !isHere(s)) return s;
    const verdict = memory.lost.get(s.sessionId);
    if (verdict !== undefined) {
      if (s.lastAt <= verdict) return lostRow(s);
      // Heard from since (a late hook event, or a resume). Live sessions lost their verdict above, so
      // where its registry was read this time and still lacks it, it is gone: judged at once, no
      // grace, so a late needs-you event raises no nudge for a dead process. A real resume registers
      // and clears it. Where nothing says, spacesheep's word stands until it can be judged again.
      const registry = memory.seen.get(s.sessionId);
      if (live && registry !== undefined && live.registries.has(registry)) {
        memory.lost.set(s.sessionId, s.lastAt);
        return lostRow(s);
      }
      memory.lost.delete(s.sessionId);
      return s;
    }
    if (!live) return s;
    const proc = live.sessions.get(s.sessionId);
    if (!proc) {
      const registry = memory.seen.get(s.sessionId);
      if (registry === undefined || !live.registries.has(registry) || now - s.lastAt < LOST_GRACE_MS) return s;
      memory.lost.set(s.sessionId, s.lastAt);
      return lostRow(s);
    }
    if (!s.stale && !s.quiet) return s;
    if (proc.status === 'busy') return { ...s, state: s.state === 'idle' ? 'idle' : 'working', stale: false, quiet: false };
    if (proc.status === 'idle') return { ...s, state: (s.background ?? 0) > 0 ? 'waiting' : 'idle', stale: false, quiet: false };
    // Claude Code's `waiting` is a dialog or input it waits on the person for.
    if (proc.status === 'waiting') return { ...s, state: 'needs_you', stale: false, quiet: false };
    return s;
  });
}

function lastSegment(path: string): string {
  const parts = path.split(/[\\/]/).filter((p) => p !== '');
  return parts.length ? parts[parts.length - 1] : '';
}

/** The group a session belongs to: repo name, else cwd (worktree stripped), else `other`. */
export function projectKey(s: Pick<Session, 'repo' | 'cwd'>): string {
  if (s.repo) {
    const seg = lastSegment(s.repo.replace(/\/+$/, '')).replace(/\.git$/, '');
    if (seg) return seg;
  }
  if (s.cwd) {
    const base = s.cwd.replace(/\\/g, '/').replace(/\/+$/, '').replace(/\/\.claude\/worktrees\/[^/]+(\/.*)?$/, '');
    const seg = lastSegment(base);
    if (seg) return seg;
  }
  return 'other';
}

/**
 * Active rows by state (needs you, working, waiting), then everything at rest by when it was last
 * active, idle and finished alike (the owner, 2026-12-12: a build that just ended belongs near the
 * top; until then idle always sat above done).
 */
export function compareSessions(a: Session, b: Session): number {
  return stateRank(a) - stateRank(b) || b.lastAt - a.lastAt;
}

function stateRank(s: Session): number {
  return isActive(s) ? STATE_ORDER.indexOf(iconState(s)) : STATE_ORDER.length;
}

/** A row at rest this recent always shows above the fold, whatever the cap. */
export const RECENT_MS = 60 * 60_000;

/** Drop excluded rows and `done` sessions older than the limit (0 keeps all done ones). */
export function visibleSessions(sessions: Session[], opts: ListOptions): Session[] {
  const cutoff = opts.hideDoneAfterHours > 0 ? opts.now - opts.hideDoneAfterHours * 3600_000 : null;
  return sessions.filter((s) => {
    if (opts.exclude?.(s)) return false;
    return cutoff === null || s.state !== 'done' || s.lastAt >= cutoff;
  });
}

/** Needs you, working or waiting; a stale session counts as idle. */
export function isActive(s: Pick<Session, 'state' | 'stale'>): boolean {
  const st = iconState(s);
  return st === 'needs_you' || st === 'working' || st === 'waiting';
}

/** A project row's description: its counts, in the line's words (`countWords`). */
export function groupDescription(sessions: Session[]): string {
  const n = (state: State) => sessions.filter((s) => iconState(s) === state).length;
  return countWords({ needsYou: n('needs_you'), working: n('working'), waiting: n('waiting'), idle: n('idle') });
}

export const scopeKey = (groupKey: string): string => groupKey;
export const dispatchedScopeKey = (groupKey: string): string => `${groupKey}\u0000dispatched`;

/**
 * Split rows into active and inactive; show every active row, and the inactive ones up to `cap`
 * unless `uncapped`. `more` is the last row: "N more…" while rows are hidden, "show fewer" when
 * the user lifted this scope's cap (`lifted`) and the cap would have hidden something.
 */
export function buildBucket(
  sessions: Session[],
  cap: number,
  opts: {
    showAll?: boolean;
    lifted?: boolean;
    active?: (s: Session) => boolean;
    /** When a row was last active, counting what is folded under it. */
    at?: (s: Session) => number;
    now?: number;
  } = {},
): Bucket {
  const live = opts.active ?? isActive;
  const sorted = [...sessions].sort(compareSessions);
  const active = sorted.filter(live);
  const at = opts.at ?? ((s: Session) => s.lastAt);
  const rest = sorted.filter((s) => !live(s)).sort((a, b) => at(b) - at(a));
  // Newest first, so the recent ones are a prefix: the cap stretches to take them all.
  const now = opts.now;
  const recent = now === undefined ? 0 : rest.filter((s) => now - at(s) < RECENT_MS).length;
  const limit = Math.max(0, Math.floor(cap), recent);
  const uncapped = opts.showAll === true || opts.lifted === true;
  const inactive = uncapped ? rest : rest.slice(0, limit);
  const hidden = rest.length - inactive.length;
  let more: MoreRow | null = null;
  if (hidden > 0) more = { kind: 'more', count: hidden };
  else if (opts.lifted && !opts.showAll && rest.length > limit) more = { kind: 'fewer' };
  return { active, inactive, hidden, more };
}

/** How far `rootOf` follows parent links before it gives up (a chain of dispatch steps). */
const MAX_PARENT_DEPTH = 32;

/**
 * The topmost visible ancestor of a session, following `parentOf` while the parent is visible.
 * A chain of dispatched steps (a → b → c) flattens under `a`; a hidden parent ends the walk, so
 * a session whose starter is not listed stays where it would be without links. Cycles stop.
 */
export function rootOf(s: Session, byId: ReadonlyMap<string, Session>, parentOf: (s: Session) => string | null): Session {
  let cur = s;
  const seen = new Set<string>([s.sessionId]);
  for (let i = 0; i < MAX_PARENT_DEPTH; i++) {
    const pid = parentOf(cur);
    const p = pid ? byId.get(pid) : undefined;
    if (!p || seen.has(p.sessionId)) break;
    seen.add(p.sessionId);
    cur = p;
  }
  return cur;
}

/** Nested sessions per top-level row: child id → its root, for every visible row with one. */
export function nestChildren(visible: Session[], parentOf?: (s: Session) => string | null): Map<string, Session[]> {
  const kids = new Map<string, Session[]>();
  if (!parentOf) return kids;
  const byId = new Map(visible.map((s) => [s.sessionId, s]));
  for (const s of visible) {
    const root = rootOf(s, byId, parentOf);
    if (root === s) continue;
    // rootOf stopped early (a cycle, or a chain past MAX_PARENT_DEPTH): its root is nested itself,
    // so nesting under it would drop the row from the tree. It stays a top-level row instead.
    const above = parentOf(root);
    if (above && above !== root.sessionId && byId.has(above)) continue;
    const list = kids.get(root.sessionId);
    if (list) list.push(s);
    else kids.set(root.sessionId, [s]);
  }
  for (const list of kids.values()) list.sort(compareSessions);
  return kids;
}

/** Branches everyone shares: two sessions on one of them have nothing else in common. */
const SHARED_BRANCH = /^(main|master|trunk|develop|dev|head|next|staging|production|prod|release([/-].*)?)$/i;

/** The job a session works on: its project and branch. Null on a shared branch or none. */
export function jobKey(s: Pick<Session, 'repo' | 'cwd' | 'branch'>): string | null {
  const branch = s.branch?.trim().replace(/^refs\/heads\//, '');
  return branch && !SHARED_BRANCH.test(branch) ? `${projectKey(s)}\u0000${branch}` : null;
}

/** When a row was last active, with what is folded under it. */
export function lastActive(s: Session, kids: readonly Session[] = []): number {
  return kids.reduce((t, k) => Math.max(t, k.lastAt), s.lastAt);
}

/**
 * `parentOf`, and for a session nobody started, the one that stands for its branch. A branch is
 * one piece of work: its build, the reviews, every retry and the landing are one row, the rest
 * folded under it. The row is the one to look at: active before ended, the work before a review
 * of it, then the latest started (not the latest heard, which would swap two running rows at every refresh).
 * Active means by state, so a session that needs you always leads its branch.
 * A session still open and not started by a launcher (a window at its prompt, any harness's) is
 * never folded: someone may be about to type in it. A launcher's run is one `isDispatched` marks,
 * or, only where job names are read (`jobNames`), one titled `<verb>-<topic>`: titles are the
 * user's, and no convention is assumed by default.
 */
export function foldJobs(
  visible: readonly Session[],
  parentOf?: (s: Session) => string | null,
  opts: { jobNames?: boolean; isDispatched?: (s: Session) => boolean } = {},
): (s: Session) => string | null {
  const byId = new Map(visible.map((s) => [s.sessionId, s]));
  const started = (s: Session): string | null => {
    const id = parentOf?.(s) ?? null;
    return id !== null && id !== s.sessionId && byId.has(id) ? id : null;
  };
  const jobs = new Map<string, Session[]>();
  for (const s of visible) {
    const key = started(s) === null ? jobKey(s) : null;
    if (key === null) continue;
    const list = jobs.get(key);
    if (list) list.push(s);
    else jobs.set(key, [s]);
  }
  const head = new Map<string, string>();
  for (const list of jobs.values()) {
    if (list.length < 2) continue;
    const rank = (s: Session): number => (isActive(s) ? STATE_ORDER.indexOf(iconState(s)) : STATE_ORDER.length);
    const looks = (s: Session): number => Number(opts.jobNames === true && isLooker(s));
    const [first] = [...list].sort(
      (a, b) =>
        rank(a) - rank(b) ||
        looks(a) - looks(b) ||
        (b.startedAt || b.lastAt) - (a.startedAt || a.lastAt) ||
        a.sessionId.localeCompare(b.sessionId),
    );
    for (const s of list) if (s !== first && folds(s)) head.set(s.sessionId, first.sessionId);
  }
  return (s) => started(s) ?? head.get(s.sessionId) ?? null;

  /** Whether a session may go under its branch's row: ended, gone silent, or a launcher's run. */
  function folds(s: Session): boolean {
    return s.state === 'done' || s.stale || (opts.isDispatched?.(s) ?? false) || (opts.jobNames === true && parseJobName(s.title) !== null);
  }
}

export function groupSessions(sessions: Session[], opts: ListOptions): Group[] {
  const visible = visibleSessions(sessions, opts);
  const kids = nestChildren(visible, opts.groupByBranch ? foldJobs(visible, opts.parentOf, { jobNames: opts.jobNames, isDispatched: opts.isDispatched }) : opts.parentOf);
  const at = (s: Session): number => lastActive(s, kids.get(s.sessionId));
  const nested = new Set<string>();
  for (const list of kids.values()) for (const k of list) nested.add(k.sessionId);
  // A row that started a session needing you or working counts as active: it must stay in view.
  const live = (s: Session): boolean => isActive(s) || (kids.get(s.sessionId)?.some(isActive) ?? false);

  const byKey = new Map<string, Session[]>();
  for (const s of visible) {
    if (nested.has(s.sessionId)) continue;
    const key = projectKey(s);
    const list = byKey.get(key);
    if (list) list.push(s);
    else byKey.set(key, [s]);
  }
  const cap = opts.inactivePerGroup ?? Infinity;
  const showAll = opts.showAllInactive === true;
  const groups: Group[] = [];
  for (const [key, list] of byKey) {
    list.sort(compareSessions);
    const isD = opts.isDispatched ?? (() => false);
    const dispatchedRows = list.filter(isD);
    const interactiveRows = list.filter((s) => !isD(s));
    const dispatched = dispatchedRows.length
      ? buildBucket(dispatchedRows, cap, { showAll, lifted: opts.expanded?.has(dispatchedScopeKey(key)), active: live, at, now: opts.now })
      : null;
    // Counts and the active sort take the nested rows too: they show inside this group.
    const children = new Map<string, Session[]>();
    for (const s of list) {
      const k = kids.get(s.sessionId);
      if (k) children.set(s.sessionId, k);
    }
    const all = [...list, ...[...children.values()].flat()].sort(compareSessions);
    groups.push({
      key,
      sessions: all,
      newest: Math.max(...all.map((s) => s.lastAt)),
      activeCount: all.filter(isActive).length,
      collapsed: !all.some(isActive),
      description: groupDescription(all),
      interactive: buildBucket(interactiveRows, cap, { showAll, lifted: opts.expanded?.has(scopeKey(key)), active: live, at, now: opts.now }),
      dispatched,
      dispatchedExpanded: dispatched !== null && dispatched.active.length > 0,
      children,
    });
  }
  // Groups with active rows first (most active, then newest), then the rest by newest.
  groups.sort((a, b) => {
    const aa = a.activeCount > 0 ? 1 : 0;
    const ba = b.activeCount > 0 ? 1 : 0;
    return ba - aa || b.activeCount - a.activeCount || b.newest - a.newest || a.key.localeCompare(b.key);
  });
  return groups;
}

export type LayoutItem =
  | { kind: 'session'; session: Session }
  | { kind: 'dispatched'; count: number; expanded: boolean }
  | { kind: 'more'; more: MoreRow; scope: string };

/**
 * A group's children in display order: interactive active rows, the dispatched node, the capped
 * interactive inactive rows, then "N more…".
 */
export function groupLayout(g: Group): LayoutItem[] {
  const out: LayoutItem[] = g.interactive.active.map((session) => ({ kind: 'session', session }));
  if (g.dispatched) {
    const d = g.dispatched;
    out.push({
      kind: 'dispatched',
      count: d.active.length + d.inactive.length + d.hidden,
      expanded: g.dispatchedExpanded,
    });
  }
  for (const session of g.interactive.inactive) out.push({ kind: 'session', session });
  if (g.interactive.more) out.push({ kind: 'more', more: g.interactive.more, scope: scopeKey(g.key) });
  return out;
}

/** The dispatched node's children: active rows, capped inactive rows, "N more…". */
export function dispatchedLayout(g: Group): LayoutItem[] {
  const d = g.dispatched;
  if (!d) return [];
  const out: LayoutItem[] = [...d.active, ...d.inactive].map((session) => ({ kind: 'session', session }));
  if (d.more) out.push({ kind: 'more', more: d.more, scope: dispatchedScopeKey(g.key) });
  return out;
}

/** A nested row's children: the sessions it started, active first. */
export function childLayout(g: Group, sessionId: string): LayoutItem[] {
  return (g.children.get(sessionId) ?? []).map((session) => ({ kind: 'session', session }));
}

/** Text of a "more" row. */
export function moreLabel(m: MoreRow): string {
  return m.kind === 'more' ? `${m.count} more in the fold…` : 'show fewer';
}

// ---------------------------------------------------------------------------------------------
// The view's summary: the activity-bar badge, the line over the list, and nudges on change.

/** Rows needing you, working, waiting and idle, over every group (nested rows included). */
export function tally(groups: readonly Group[]): { needsYou: number; working: number; waiting: number; idle: number } {
  let needsYou = 0;
  let working = 0;
  let waiting = 0;
  let idle = 0;
  for (const g of groups) {
    for (const s of g.sessions) {
      const st = iconState(s);
      if (st === 'needs_you') needsYou++;
      else if (st === 'working') working++;
      else if (st === 'waiting') waiting++;
      else if (st === 'idle') idle++;
    }
  }
  return { needsYou, working, waiting, idle };
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The badge's tooltip; null when nothing needs you (no badge). */
export function badgeTooltip(needsYou: number): string | null {
  return needsYou > 0 ? `${plural(needsYou, 'session needs', 'sessions need')} you` : null;
}

/**
 * Counts in the view's short words, one form for the line over the list and every project row
 * (the owner, 2026-12-13: "0 wait, X work, Y idle", then "keep the dots as spacers" and "don't
 * render 0 counts"): `1 wait · 12 work · 30 idle`, a zero left out, empty when all are. A session
 * waiting on its own work counts as work: it needs nothing from you. Ended ones are not counted.
 */
export function countWords(t: { needsYou: number; working: number; waiting: number; idle: number }): string {
  const parts: [number, string][] = [
    [t.needsYou, 'wait'],
    [t.working + t.waiting, 'work'],
    [t.idle, 'idle'],
  ];
  return parts
    .filter(([n]) => n > 0)
    .map(([n, word]) => `${n} ${word}`)
    .join(' · ');
}

/** The line over the list: `countWords` over every row, nested ones included; null when it says nothing. */
export function countLine(groups: readonly Group[]): string | null {
  return countWords(tally(groups)) || null;
}

export type NudgeKind = 'needsYou' | 'finished';

export interface Nudge {
  kind: NudgeKind;
  sessions: Session[];
}

/** What `nudgeFor` remembers of a row: the state it showed and when it last moved. */
export interface Seen {
  state: State;
  lastAt: number;
}

/**
 * Sessions that just started needing you, or just finished, since the previous refresh. Only
 * a row seen before with another state counts: the first load nudges nothing, and a row that
 * was already waiting does not nudge again. Needing you wins over finishing.
 */
export function nudgeFor(previous: ReadonlyMap<string, Seen>, sessions: readonly Session[]): Nudge | null {
  const needs: Session[] = [];
  const finished: Session[] = [];
  for (const s of sessions) {
    const before = previous.get(s.sessionId)?.state;
    const now = iconState(s);
    if (before === undefined) {
      // New since the last refresh and already waiting (a step that hit a prompt within one
      // refresh). The first load has an empty map and nudges nothing.
      if (previous.size > 0 && now === 'needs_you') needs.push(s);
      continue;
    }
    if (now === before) continue;
    if (now === 'needs_you') needs.push(s);
    else if ((before === 'working' || before === 'waiting') && now === 'done' && s.outcome !== 'lost') finished.push(s);
  }
  if (needs.length) return { kind: 'needsYou', sessions: needs };
  if (finished.length) return { kind: 'finished', sessions: finished };
  return null;
}

/** The state each row shows, for the next `nudgeFor`. */
export function stateMap(sessions: readonly Session[]): Map<string, Seen> {
  return new Map(sessions.map((s) => [s.sessionId, { state: iconState(s), lastAt: s.lastAt }]));
}

/**
 * `stateMap` of this refresh, plus what `previous` knew of rows missing from it whose last move
 * is after `cutoff`. An extra source's page (src/pages.ts) can drop a row for a refresh or more
 * (a read that failed with no kept page, or a kept page past its five minutes); remembered, it
 * comes back as seen, so one already waiting does not nudge again and one that changed while
 * away still does. A missing row is forgotten once its own last move is older than `cutoff`.
 */
export function rememberStates(previous: ReadonlyMap<string, Seen>, sessions: readonly Session[], cutoff: number): Map<string, Seen> {
  const next = stateMap(sessions);
  for (const [id, seen] of previous) if (!next.has(id) && seen.lastAt >= cutoff) next.set(id, seen);
  return next;
}

/** The rows of `seen` already waiting: all a restored copy is trusted to say (see `restore`). */
export function waitingOnly(seen: ReadonlyMap<string, Seen>): Map<string, Seen> {
  return new Map([...seen].filter(([, s]) => s.state === 'needs_you'));
}

/** The status-bar text of a nudge (codicon syntax); `label` names a session. */
export function nudgeText(n: Nudge, label: (s: Session) => string): string {
  const one = n.sessions.length === 1 ? oneLine(label(n.sessions[0]), 48) : null;
  if (n.kind === 'needsYou') {
    return one ? `$(bell) Baa, ${one} needs you` : `$(bell) Baa, ${n.sessions.length} sessions need you`;
  }
  return one ? `$(check) Back in the fold: ${one}` : `$(check) ${n.sessions.length} sessions back in the fold`;
}

// ---------------------------------------------------------------------------------------------
// Dispatched (non-interactive) sessions, and machine names.

/**
 * Default for `sheepfold.dispatchedTitlePattern`: off. Titles are the user's own, so no
 * convention can be assumed; the transcript's `sdk-cli` entrypoint marks dispatched rows anyway.
 */
export const DEFAULT_DISPATCHED_PATTERN = '';

/** The README's example: titles like "repo: topic · host", as one launcher names its runs. */
export const EXAMPLE_DISPATCHED_PATTERN = '\\s·\\s\\S+$';

/** A user-given regex source, or null when it is empty or invalid. */
export function compileDispatchedPattern(source: string | null | undefined): RegExp | null {
  if (!source) return null;
  try {
    return new RegExp(source);
  } catch {
    return null;
  }
}

/**
 * Dispatched when the transcript's entrypoint is `sdk-cli`, or the title matches the pattern.
 * A remote row has no transcript here, so only the title can say.
 */
export function isDispatched(entrypoint: string | null, title: string | null, pattern: RegExp | null): boolean {
  if (entrypoint === 'sdk-cli') return true;
  return Boolean(pattern && title && pattern.test(title));
}

/** The suffixes the spacesheep CLI drops from a hostname when it names the machine. */
const HOST_SUFFIX = /\.(local|lan|home)$/i;

/** This machine's name as shown: the name the CLI reports under, else the hostname as it trims it. */
export function machineName(hostname: string, cliMachine?: string | null): string {
  return cliMachine || hostname.replace(HOST_SUFFIX, '');
}

/** One line, whitespace collapsed, at most `max` characters. */
export function oneLine(text: string, max = 60): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

/** `<root>/.claude/worktrees/<name>[/...]` → `<name>`, else null. */
export function worktreeName(cwd: string | null): string | null {
  return cwd ? (/[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)/.exec(cwd)?.[1] ?? null) : null;
}

/**
 * Title, else the first ask, else (local rows) the first real user message of the transcript,
 * else the worktree it runs in, else the first 8 characters of the id. Injected boilerplate is no
 * title: a run's worktree says more than the start of a file every run begins with.
 */
export function sessionLabel(s: Session, transcriptFirstUser?: string | null): string {
  const said = (text: string | null): string | null => (text && !INJECTED_ASK.test(text) ? text : null);
  const title = said(s.title);
  if (title) return title;
  const ask = said(s.firstAsk);
  if (ask) return ask.slice(0, 60);
  const t = transcriptFirstUser ? oneLine(transcriptFirstUser) : '';
  return t || worktreeName(s.cwd) || s.sessionId.slice(0, 8);
}

/**
 * Seconds until the next refresh. The badge and the nudges need the list while the view is
 * hidden too, so a hidden view still polls, at most once a minute. A setting that is not a
 * finite number (a string in settings.json) counts as the default, never as NaN.
 */
export function refreshDelaySeconds(setting: unknown, visible: boolean): number {
  const base = typeof setting === 'number' && Number.isFinite(setting) ? Math.max(5, setting) : 20;
  return visible ? base : Math.max(base, 60);
}

/** `now`, `3m`, `2h`, `yesterday`, `5d`. */
export function relativeTime(lastAt: number, now: number): string {
  const ms = Math.max(0, now - lastAt);
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'now';
  if (min < 60) return `${min}m`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return days < 2 ? 'yesterday' : `${days}d`;
}

function stripLocalSuffix(name: string): string {
  return name.replace(HOST_SUFFIX, '').toLowerCase();
}

/**
 * A session is local when its machine is this host (ignoring a `.local` suffix and case) or is
 * listed in `localMachines`. A session that names no machine cannot be told apart, so it counts
 * as local: the Claude Code extension is the only opener that can try it.
 */
export function isLocal(
  machine: string | null,
  hostname: string,
  localMachines: readonly string[],
  cliMachine?: string | null,
): boolean {
  if (!machine) return true;
  const m = stripLocalSuffix(machine);
  if (m === stripLocalSuffix(hostname)) return true;
  if (cliMachine && m === stripLocalSuffix(cliMachine)) return true;
  return localMachines.some((l) => stripLocalSuffix(l) === m);
}

/** The icon id a session shows; a stale session looks idle whatever its state says. */
export function iconState(s: Pick<Session, 'state' | 'stale'>): State {
  return s.stale ? 'idle' : s.state;
}

export function expandHome(path: string, home: string): string {
  if (path === '~') return home;
  if (path.startsWith('~/') || path.startsWith('~\\')) return home.replace(/[\\/]+$/, '') + path.slice(1);
  return path;
}

/**
 * A path for comparing: forward slashes, no trailing slash, and a Windows drive path in lower
 * case (its file system ignores case, and VS Code and Claude Code disagree on the drive letter's).
 */
export function normPath(p: string): string {
  const s = p.replace(/\\/g, '/').replace(/(.)\/+$/, '$1');
  return /^[a-zA-Z]:(\/|$)/.test(s) ? s.toLowerCase() : s;
}

/** A folder URI as parts: what `vscode.Uri` carries, without importing vscode. */
export interface FolderParts {
  scheme: string;
  authority: string;
  path: string;
}

/**
 * Whether two folder URIs name the same folder: scheme exact, authority without case, path
 * through `normPath` (a URI path spells a Windows drive as `/C:/x` or `/c:/x`), and without case
 * at all when `ignoreCase` (as VS Code matches a folder to its window: always, but for local
 * files on Linux).
 */
export function sameFolder(a: FolderParts, b: FolderParts, ignoreCase = false): boolean {
  const path = (p: string) => {
    const n = normPath(p.replace(/^\/([a-zA-Z]:)/, '$1'));
    return ignoreCase ? n.toLowerCase() : n;
  };
  return a.scheme === b.scheme && a.authority.toLowerCase() === b.authority.toLowerCase() && path(a.path) === path(b.path);
}

/** Whether `cwd` is one of the workspace folders or inside one. */
export function isInsideFolders(cwd: string, folders: readonly string[], home: string): boolean {
  const norm = (p: string) => normPath(expandHome(p, home));
  const c = norm(cwd);
  return folders.some((f) => {
    const n = norm(f);
    return c === n || c.startsWith(n + '/');
  });
}

function fill(template: string, s: Pick<Session, 'source' | 'sessionId' | 'machine'>): string {
  const sub: Record<string, string> = {
    source: s.source ?? '',
    id: s.sessionId,
    machine: s.machine ?? '',
  };
  return template.replace(/\{(source|id|machine)\}/g, (_, k: string) => encodeURIComponent(sub[k]));
}

function joinUrl(base: string, path: string): string {
  const p = path.startsWith('/') ? path : '/' + path;
  return base.replace(/\/+$/, '') + p;
}

/** The session's URL on the local mirror. */
export function mirrorSessionUrl(s: Pick<Session, 'source' | 'sessionId' | 'machine'>, o: RemoteOptions): string {
  return joinUrl(o.mirrorUrl, fill(o.remoteSessionPath, s));
}

/** The same path on the spacesheep site itself. */
export function fallbackSessionUrl(s: Pick<Session, 'source' | 'sessionId' | 'machine'>, o: RemoteOptions): string {
  return joinUrl(o.siteOrigin || FALLBACK_BASE, fill(o.remoteSessionPath, s));
}

/**
 * Any page of the spacesheep site (a doc's course page, a board) on the mirror: the same path,
 * query and fragment under the mirror's origin. Null for a page of another site.
 */
export function mirrorPageUrl(url: string, mirrorOrigin: string, siteOrigin: string | null | undefined): string | null {
  try {
    const u = new URL(url);
    if (u.origin !== new URL(siteOrigin || FALLBACK_BASE).origin) return null;
    return `${mirrorOrigin.replace(/\/+$/, '')}${u.pathname}${u.search}${u.hash}`;
  } catch {
    return null;
  }
}

/**
 * The mirror's base URL from `spacesheep mirror status --json`: `{ pid, port, site, ... }` while
 * one runs, `{ running: false }` when none does. A mirror of another site (a dev server) does
 * not count, and the port is read, never assumed. Null for anything else.
 */
export function mirrorFromStatus(text: string, site: string): string | null {
  try {
    const s = JSON.parse(text) as { port?: unknown; site?: unknown; running?: unknown } | null;
    if (!s || s.running === false) return null;
    if (typeof s.site !== 'string' || s.site.replace(/\/+$/, '') !== site.replace(/\/+$/, '')) return null;
    const port = s.port;
    return typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536 ? `http://localhost:${port}` : null;
  } catch {
    return null;
  }
}

/**
 * `sheepfold.openIn` as it applies: `browser` or `editor`, and while openIn is set nowhere, the
 * deprecated `remoteOpenIn: external` still means the browser.
 */
export function resolveOpenIn(openIn: { explicit: unknown; effective: unknown }, remoteOpenIn: unknown): 'editor' | 'browser' {
  if (openIn.explicit === undefined && remoteOpenIn === 'external') return 'browser';
  return openIn.effective === 'browser' ? 'browser' : 'editor';
}

/** The Claude Code extension's URI-handler form of "open this session". */
export function claudeCodeUri(scheme: string, sessionId: string): string {
  return `${scheme}://anthropic.claude-code/open?session=${encodeURIComponent(sessionId)}`;
}

/** The CLI could not be started at all: not installed, or not where `sheepfold.cli` says. */
export class CliMissingError extends Error {}

/**
 * Whether a failed run means the program is not there: `ENOENT` from the OS, or, on Windows where
 * a `.cmd` shim runs through cmd.exe, that shell's own message (it exits 1 and prints to stderr).
 * Any other failure (a crash, a timeout, a signed-out CLI) means it is installed.
 */
export function missingProgram(err: { code?: unknown } | null, stderr: string, win: boolean): boolean {
  return err?.code === 'ENOENT' || (win && /is not recognized as an internal or external command/i.test(stderr));
}

/** The Get started walkthrough: its id, and the `workbench.action.openWalkthrough` argument for a step. */
export const WALKTHROUGH = '220labs.sheepfold#sheepfold.getStarted';
export type WalkthroughStep = 'spacesheep' | 'regatta';
export function walkthroughArgs(step: WalkthroughStep): { category: string; step: string } {
  // VS Code joins the two itself: the step it selects is `<category>#<step>`.
  return { category: WALKTHROUGH, step };
}

/** First non-empty line of the CLI's stderr, for the welcome message. */
export function firstLine(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t) return t;
  }
  return '';
}

/**
 * The hover as label/value pairs, and what search reads: one list, so a row found by a word always
 * shows that word in its hover. `now` adds when it started.
 */
const OUTCOME_GLYPH: Record<Outcome, string> = { finished: '✓', unfinished: '◌', lost: '✕' };

const OUTCOME_WORDS: Record<Outcome, string> = {
  finished: 'ended, the work done (spacesheep\'s summary)',
  unfinished: 'ended, the work not done (spacesheep\'s summary)',
  lost: 'ended without a word: its process is gone (died or killed)',
};

/** The hover's state: what the row's mark means, in words. */
export function stateWords(s: Pick<Session, 'state' | 'stale' | 'quiet' | 'background' | 'outcome'>): string {
  // The state's own word first, so a search for it finds every row in it.
  if (s.outcome) return `${STATE_LABEL[s.state]} · ${OUTCOME_WORDS[s.outcome]}`;
  if (s.state === 'waiting' && !s.stale) {
    const n = s.background ?? 0;
    return `waiting on ${n === 1 ? '1 background task' : `${n} background tasks`}`;
  }
  if (s.quiet) return `${STATE_LABEL[s.state]}, nothing heard for a while (a long command, or it died)`;
  return s.stale ? `${STATE_LABEL[s.state]} (stale)` : STATE_LABEL[s.state];
}

export function tooltipFields(s: Session, fallbackMachine?: string | null, now?: number): Array<[string, string]> {
  const fields: Array<readonly [string, string | null]> = [
    ['State', stateWords(s)],
    ['Model', modelField(s.model)],
    ['Effort', s.effort],
    ['Machine', s.machine ?? fallbackMachine ?? null],
    ['Folder', s.cwd],
    ['Repo', s.repo],
    ['Branch', s.branch],
    ['Source', s.source],
    ['Started', now !== undefined && s.startedAt > 0 ? relativeTime(s.startedAt, now) : null],
    ['Turns', s.turns ? String(s.turns) : null],
    ['Last tool', s.lastTool],
    ['Title', s.title],
    ['First ask', s.firstAsk],
    ['Session', s.sessionId],
    ['Parent', s.parentId],
    ['URL', s.url],
    ...s.meta,
  ];
  return fields.filter((f) => f[1] !== null).map(([label, value]) => [label, value as string]);
}

/**
 * What a query is matched against: the row's label, its hover, and the model's raw id on its own,
 * so `/^gemini-4/` can anchor on it (the hover's line is `Gemini 4 Argon (gemini-…)`).
 */
export function searchFields(s: Session, label: string, fallbackMachine?: string | null, now?: number): Array<readonly [string, string]> {
  return [['Title', label], ...tooltipFields(s, fallbackMachine, now), ...(s.model ? ([['Model', s.model]] as const) : [])];
}

/** The hover's model: `Opus 5.5 (claude-opus-5-5)`, or the id alone when it reads as is. */
function modelField(model: string | null): string | null {
  const name = modelName(model);
  return name && name !== model ? `${name} (${model})` : model;
}

/** How a row says its model: the drawn glyph (effort-coloured), its name, or neither. */
export type ModelStyle = 'glyph' | 'name' | 'none';

/**
 * `sheepfold.modelStyle` as it applies: `glyph` (the default), `name` or `none`, and while it is
 * set nowhere, the deprecated `showModel: false` still means `none`.
 */
export function resolveModelStyle(modelStyle: { explicit: unknown; effective: unknown }, showModel: unknown): ModelStyle {
  if (modelStyle.explicit === undefined && showModel === false) return 'none';
  const v = modelStyle.effective;
  return v === 'name' || v === 'none' ? v : 'glyph';
}

/**
 * `3m`, then the openability hint: `3m ↗ app`, `3m ⇄ mD`, `3m no transcript`.
 * Without a classification, only a remote machine is hinted (the v0.1 form). With the `name` style
 * the model leads: `Opus 5.5 · 3m ↗ app` (the mark says the family; the name says the tier). The
 * `glyph` style adds no text: the row draws the glyph before this. `label` shortens a machine's name (see `machineLabeler`).
 */
export function sessionDescription(
  s: Session,
  now: number,
  local: boolean,
  c?: Classification,
  host?: string | null,
  style: ModelStyle | boolean = 'none',
  label: MachineLabel = (m) => m,
  at: number = s.lastAt,
): string {
  // How it ended leads the time, one quiet character; the hover says it in words. Only beside its
  // own time: a folded session's later time is not when this one ended.
  const t = s.outcome && at === s.lastAt ? `${OUTCOME_GLYPH[s.outcome]} ${relativeTime(at, now)}` : relativeTime(at, now);
  const hint = c ? openHint(c, s, label) : !local && s.machine ? `⇄ ${label(s.machine)}` : '';
  // In glyph style the row draws the glyph itself (`ViewNode.glyph`): no name, the hover gives it.
  const lead = style === true || style === 'name' ? modelName(s.model) : null;
  const parts = [lead ? `${lead} · ${t}` : t];
  if (hint) parts.push(hint);
  // A remote row's hint already names its machine; `host` is the toggle's name for the others.
  if (host && !hint.startsWith('⇄')) parts.push(`@${label(host)}`);
  return parts.join(' ');
}

// ---------------------------------------------------------------------------------------------
// Machine labels: a machine's name folded to a small label for a row.

/** A machine's name → the label a row shows. */
export type MachineLabel = (machine: string) => string;

const SEPARATOR = /[-_. ]/;

/** Two characters: the first, then the next capital or the one after a separator, else the second. */
function twoLetters(name: string): string {
  const c = Array.from(name);
  for (let i = 1; i < c.length; i++) {
    if (SEPARATOR.test(c[i])) {
      if (i + 1 < c.length && !SEPARATOR.test(c[i + 1])) return c[0] + c[i + 1];
    } else if (c[i] !== c[i].toLowerCase() && c[i - 1] !== c[i - 1].toUpperCase()) {
      // A capital after a lower-case letter is a hump (`myDesk`); in an all-caps name
      // (Windows' `DESKTOP-AB12CD`) it is not, and the letter after the separator counts.
      return c[0] + c[i];
    }
  }
  return c.slice(0, 2).join('');
}

/**
 * Labels for `machines`: `sheepfold.machineLabels` overrides (any short string; matched as
 * `findRemote` matches, case and a `.local`-style suffix ignored), else two characters
 * (`myDesk` → `mD`, `build-agent` → `ba`, `laptop` → `la`). Two machines that would share an
 * automatic label get their first three characters, and if those are equal their full names.
 * Computed over the whole list so a label never means two machines at once. A name not in the
 * list is labelled as if it were alone.
 */
export function machineLabeler(machines: ReadonlyArray<string | null>, overrides: unknown): MachineLabel {
  const custom = new Map<string, string>();
  if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
    for (const [k, v] of Object.entries(overrides as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) custom.set(stripLocalSuffix(k), v.trim());
    }
  }
  const names = new Map<string, string>(); // key → the name as shown, first seen
  for (const m of machines) {
    if (!m) continue;
    const bare = m.replace(HOST_SUFFIX, '');
    if (!names.has(bare.toLowerCase())) names.set(bare.toLowerCase(), bare);
  }
  const widths: Array<(n: string) => string> = [twoLetters, (n) => Array.from(n).slice(0, 3).join(''), (n) => n];
  const auto = new Map<string, string>();
  let pending = [...names.keys()].filter((k) => !custom.has(k));
  // Machines with an override take no part: their automatic label never shows.
  for (let w = 0; w < widths.length && pending.length; w++) {
    const by = new Map<string, string[]>();
    for (const k of pending) {
      const l = widths[w](names.get(k)!);
      const g = by.get(l.toLowerCase());
      if (g) g.push(k);
      else by.set(l.toLowerCase(), [k]);
    }
    pending = [];
    for (const group of by.values()) {
      if (group.length === 1 || w === widths.length - 1) for (const k of group) auto.set(k, widths[w](names.get(k)!));
      else pending.push(...group);
    }
  }
  return (machine) => {
    const key = stripLocalSuffix(machine);
    return custom.get(key) ?? auto.get(key) ?? twoLetters(machine.replace(HOST_SUFFIX, ''));
  };
}

// ---------------------------------------------------------------------------------------------
// Openability: can a click on this row open something, and what.

export type Openability = 'here' | 'otherFolder' | 'remote' | 'empty' | 'noTranscript' | 'sdk' | 'otherAgent';

/**
 * Entrypoints of sessions run through an Agent SDK. Claude Code's session list leaves these out
 * (its extension 2.1.299 filters the same three), and its open command, handed an id it does not
 * list, starts a blank session instead of failing — so a click on one must not go there.
 * Plain `claude -p` runs are `sdk-cli` too. The same filter also drops a `sessionKind` of `daemon`
 * or `daemon-worker`; those are not read here yet (none seen in real transcripts, 2026-10-14).
 */
export const SDK_ENTRYPOINTS: ReadonlySet<string> = new Set(['sdk-cli', 'sdk-ts', 'sdk-py']);

export interface Classification {
  kind: Openability;
  /** otherFolder: the session's own folder no longer exists (a removed worktree). */
  cwdGone: boolean;
  /** otherFolder: the folder to open (the cwd, or the repo root when the cwd is gone). */
  folder: string | null;
  /** The first real user message of the local transcript, for a nameless row's label. */
  firstUser: string | null;
  /** Non-interactive session (see `isDispatched`). */
  dispatched: boolean;
}

/**
 * Whether a remote row may offer "open over SSH and resume there". A dispatched row most likely
 * ran through an SDK, which Claude Code over there would open blank; its transcript is not here
 * to say for sure, so it goes to spacesheep.
 */
export function offersSshResume(c: Pick<Classification, 'kind' | 'dispatched'>): boolean {
  return c.kind === 'remote' && !c.dispatched;
}

/** What is known about a session's transcript file on this machine. */
export interface TranscriptInfo {
  found: boolean;
  /** At least one user line that is not meta. */
  hasUser: boolean;
  firstUser: string | null;
  /** The `entrypoint` of the first transcript line that carries one (`cli`, `sdk-cli`, ...). */
  entrypoint?: string | null;
  /** The `cwd` of the first transcript line that carries one: the folder the session ran in. */
  cwd?: string | null;
  /** The name given with `/rename` or `--name`, when a line before the first prompt has one. */
  title?: string | null;
}

/** The filesystem side of `classify`, injected so the logic stays pure. */
export interface ClassifyContext {
  /** Whether the row's machine is this one (see `isLocal`). */
  local: boolean;
  /** Open workspace folders (local paths). */
  folders: readonly string[];
  home: string;
  /** The transcript of a session; `cwd` (home expanded, or null) lets it look in one place first. */
  transcript: (sessionId: string, cwd: string | null) => TranscriptInfo;
  dirExists: (path: string) => boolean;
  /** Compiled `sheepfold.dispatchedTitlePattern`. */
  dispatchedPattern?: RegExp | null;
}

/** `<root>/.claude/worktrees/<x>[/...]` → `<root>`; any other path unchanged (no trailing slash). */
export function repoRoot(path: string): string {
  // Either separator, the path's own case: the result is a folder to open, not only a key.
  return path.replace(/(.)[\\/]+$/, '$1').replace(/[\\/]\.claude[\\/]worktrees[\\/][^\\/]+([\\/].*)?$/, '');
}

const NO_TRANSCRIPT: TranscriptInfo = { found: false, hasUser: false, firstUser: null };

function result(kind: Openability, extra: Partial<Classification> = {}): Classification {
  return { kind, cwdGone: false, folder: null, firstUser: null, dispatched: false, ...extra };
}

/** Whether Claude Code can open a session: not Codex's or Antigravity's. A row naming no source may be. */
export function claudeCanOpen(s: Pick<Session, 'source'>): boolean {
  return !s.source || s.source === 'claude-code';
}

/**
 * Whether another agent's session ran, for a row with no turns and no name. A headless Codex run
 * reports just that while it works, and every such run was hidden as empty until 0.10.0: for
 * these a tool call or a live state is the evidence; a stale row keeps the state it last had.
 * Claude Code's rows stay out of this: it counts turns, and a window opened and never prompted
 * can read `working` with none.
 */
function otherAgentRan(s: Session): boolean {
  return !claudeCanOpen(s) && (Boolean(s.lastTool) || s.state === 'working' || s.state === 'needs_you');
}

/**
 * Decide what a click on a row can do. Order matters:
 *  1. Nothing to show or open: no turns, no title, no first ask, and not another agent's run
 *     (`otherAgentRan`) → `empty` (any machine).
 *  2. Another machine → `remote`.
 *  3. Another agent's session here (Codex, Antigravity) → `otherAgent`: its transcript is not
 *     Claude Code's to find or open.
 *  4. This machine, by the transcript:
 *     none → `noTranscript` (or `empty` when the row has no title, ask or turns either);
 *     no user message → `empty`;
 *     run through an SDK (`SDK_ENTRYPOINTS`) → `sdk`, wherever its cwd is;
 *     cwd exists and is inside an open folder (or is one) → `here`;
 *     cwd exists outside them → `otherFolder`;
 *     cwd removed: inside an open folder → `noTranscript` (a removed worktree opens blank);
 *     outside → `otherFolder` at the repo root when that exists, else `noTranscript`.
 * A local row without a cwd cannot be placed; it counts as `here` (the extension may still try).
 */
export function classify(s: Session, ctx: ClassifyContext): Classification {
  let entrypoint: string | null = null;
  const c = classifyOpen(s, ctx, (e) => (entrypoint = e));
  return { ...c, dispatched: isDispatched(entrypoint, s.title, ctx.dispatchedPattern ?? null) };
}

function classifyOpen(s: Session, ctx: ClassifyContext, seenEntrypoint: (e: string | null) => void): Classification {
  const named = Boolean(s.title || s.firstAsk);
  if (s.turns === 0 && !named && !otherAgentRan(s)) return result('empty');
  if (!ctx.local) return result('remote');
  if (!claudeCanOpen(s)) return result('otherAgent');

  const t = ctx.transcript(s.sessionId, s.cwd ? expandHome(s.cwd, ctx.home) : null) ?? NO_TRANSCRIPT;
  seenEntrypoint(t.entrypoint ?? null);
  if (!t.found) {
    return named || (s.turns ?? 0) > 0 ? result('noTranscript') : result('empty');
  }
  if (!t.hasUser) return result('empty');
  const firstUser = t.firstUser;
  if (t.entrypoint && SDK_ENTRYPOINTS.has(t.entrypoint)) return result('sdk', { firstUser });

  if (!s.cwd) return result('here', { firstUser });
  // `cwd` keeps its own case and separators (it is opened); `key` is for comparing.
  const cwd = expandHome(s.cwd, ctx.home).replace(/(.)[\\/]+$/, '$1');
  const key = normPath(cwd);
  const inside = isInsideFolders(cwd, ctx.folders, ctx.home);
  const exactFolder = ctx.folders.some((f) => normPath(expandHome(f, ctx.home)) === key);
  // Claude Code only probes worktrees git still lists, so a removed one opens blank: `here`
  // needs the cwd to exist (an open workspace folder itself is taken as existing).
  if (exactFolder) return result('here', { firstUser, folder: cwd });
  if (ctx.dirExists(cwd)) return result(inside ? 'here' : 'otherFolder', { firstUser, folder: cwd });
  if (inside) return result('noTranscript', { firstUser, cwdGone: true });

  const root = repoRoot(cwd);
  if (normPath(root) !== key && ctx.dirExists(root)) {
    return result('otherFolder', { firstUser, folder: root, cwdGone: true });
  }
  return result('noTranscript', { firstUser, cwdGone: true });
}

function goneLabel(s: Pick<Session, 'cwd'>): string {
  return s.cwd && normPath(repoRoot(s.cwd)) !== normPath(s.cwd) ? 'worktree removed' : 'folder removed';
}

/** The hint after the time in a row's description. */
export function openHint(c: Classification, s: Pick<Session, 'repo' | 'cwd' | 'machine'>, label: MachineLabel = (m) => m): string {
  switch (c.kind) {
    case 'otherFolder':
      return `↗ ${projectKey(s)}`;
    case 'remote':
      return s.machine ? `⇄ ${label(s.machine)}` : '';
    case 'noTranscript':
      return c.cwdGone ? goneLabel(s) : 'no transcript';
    case 'sdk':
      return 'SDK';
    case 'otherAgent':
    default:
      return '';
  }
}

/** One line for the tooltip: what a click will do. */
export function clickHint(
  c: Classification,
  s: Pick<Session, 'repo' | 'cwd' | 'machine' | 'source'>,
  canSsh: boolean,
  resume = true,
): string {
  switch (c.kind) {
    case 'here':
      return 'Click: open in Claude Code.';
    case 'otherFolder':
      return resume
        ? `Click: open ${projectKey(s)} in a new window and resume there, or show on spacesheep.`
        : 'Click: show on spacesheep (the folder is not open here).';
    case 'remote':
      return canSsh && resume && claudeCanOpen(s)
        ? `Click: open on ${s.machine} over SSH and resume there, or show on spacesheep.`
        : 'Click: show on spacesheep.';
    case 'noTranscript':
      return c.cwdGone
        ? `Click: show on spacesheep (the ${goneLabel(s).replace(' removed', '')} was removed, so Claude Code cannot resume it).`
        : "Click: show on spacesheep (the transcript isn't on this machine).";
    case 'sdk':
      return 'Click: show on spacesheep (it ran through the SDK, and Claude Code cannot open SDK sessions).';
    case 'otherAgent':
      return `Click: show on spacesheep (Claude Code cannot open a ${s.source} session).`;
    case 'empty':
      return 'This session never got a prompt; nothing to open.';
  }
}

/** Hide empty rows unless the user asked to see them. */
export function excludeEmpty(classes: ReadonlyMap<string, Classification>, showEmpty: boolean) {
  return (s: Session): boolean => !showEmpty && classes.get(s.sessionId)?.kind === 'empty';
}

// ---------------------------------------------------------------------------------------------
// Transcript lookup: where Claude Code keeps its config.

export interface ConfigDirInputs {
  /** `sheepfold.claudeConfigDir`: wins when set. */
  setting?: string | null;
  /** `claudeCode.environmentVariables`: an array of { name, value }. */
  claudeCodeEnv?: unknown;
  /** The process environment's CLAUDE_CONFIG_DIR. */
  processEnv?: string | null;
  home: string;
}

/** Setting, else the Claude Code extension's own env entry, else the process env, else `~/.claude`. */
export function resolveConfigDir(i: ConfigDirInputs): string {
  const pick = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
  let dir = pick(i.setting);
  if (!dir && Array.isArray(i.claudeCodeEnv)) {
    for (const e of i.claudeCodeEnv) {
      const entry = e as { name?: unknown; value?: unknown } | null;
      if (entry && entry.name === 'CLAUDE_CONFIG_DIR') {
        dir = pick(entry.value);
        if (dir) break;
      }
    }
  }
  dir = dir ?? pick(i.processEnv) ?? '~/.claude';
  return expandHome(dir, i.home).replace(/\/+$/, '') || '/';
}

// ---------------------------------------------------------------------------------------------
// Opening on another machine over SSH, and resuming after a window reload.

export interface RemoteHost {
  sshHost: string;
  home: string;
}

/** The `sheepfold.remotes` entry for a machine (case and `.local` ignored), if well formed. */
export function findRemote(remotes: unknown, machine: string | null): RemoteHost | null {
  if (!machine || !remotes || typeof remotes !== 'object') return null;
  const want = stripLocalSuffix(machine);
  for (const [name, v] of Object.entries(remotes as Record<string, unknown>)) {
    if (stripLocalSuffix(name) !== want) continue;
    const e = v as { sshHost?: unknown; home?: unknown } | null;
    if (e && typeof e.sshHost === 'string' && e.sshHost.trim() && typeof e.home === 'string' && e.home.trim()) {
      return { sshHost: e.sshHost.trim(), home: e.home.trim() };
    }
  }
  return null;
}

/** A session's folder on the remote machine: `~` is the configured home; relative paths hang off it. */
export function remotePath(home: string, cwd: string | null): string {
  const h = home.replace(/\/+$/, '') || '';
  if (!cwd || cwd === '~') return h || '/';
  if (cwd.startsWith('~/')) return h + cwd.slice(1);
  if (cwd.startsWith('/')) return cwd;
  return `${h}/${cwd}`;
}

/**
 * The parts of `vscode-remote://ssh-remote+<host><path>` for a session's folder on another
 * machine, for `vscode.Uri.from`: built from parts, a `#`, `?` or `%` in the path stays part of
 * the path, where a string through `Uri.parse` would end it or decode it. A URI with an
 * authority needs a path that starts with `/` (Uri.from throws otherwise), so a relative `home`
 * gets one.
 */
export function sshFolderUri(host: RemoteHost, cwd: string | null): { scheme: 'vscode-remote'; authority: string; path: string } {
  const p = remotePath(host.home, cwd);
  return { scheme: 'vscode-remote', authority: `ssh-remote+${host.sshHost}`, path: p.startsWith('/') ? p : `/${p}` };
}

export interface PendingOpen {
  sessionId: string;
  /** The folder the new window will have open (a local path, or a path on the remote host). */
  folder: string;
  /** Unix ms when it was stored. */
  at: number;
  /** Unix ms when a window took it; until it is done or fails, no other window runs it too. */
  takenAt?: number;
}

export const PENDING_MAX_AGE_MS = 120_000;
/** How long a taken hand-over is left to the window that took it (activation and polling: ~20 s). */
export const PENDING_TAKEN_HOLD_MS = 45_000;
/**
 * How long an expired hand-over stays before any window clears it: the clicking window looks
 * at `PENDING_MAX_AGE_MS + 1000` to say none took it, and a window focused in between must not
 * delete the file first and silence that warning.
 */
export const PENDING_CLEAR_GRACE_MS = 5_000;

export function parsePending(v: unknown): PendingOpen | null {
  const p = v as Partial<PendingOpen> | null;
  if (!p || typeof p !== 'object') return null;
  if (typeof p.sessionId !== 'string' || !p.sessionId) return null;
  if (typeof p.folder !== 'string' || !p.folder) return null;
  if (typeof p.at !== 'number' || !Number.isFinite(p.at)) return null;
  const q: PendingOpen = { sessionId: p.sessionId, folder: p.folder, at: p.at };
  if (typeof p.takenAt === 'number' && Number.isFinite(p.takenAt)) q.takenAt = p.takenAt;
  return q;
}

function trimSlash(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

/**
 * A pending open applies to a window when it is under two minutes old (and not from the future)
 * and its folder is one of the window's workspace folders. `windowFolders` carries both the
 * `fsPath` and the remote `path` of each folder.
 */
export function pendingMatches(p: PendingOpen, now: number, windowFolders: readonly string[]): boolean {
  const age = now - p.at;
  if (age < 0 || age >= PENDING_MAX_AGE_MS) return false;
  // Lowercased, because VS Code focuses the window for a folder whatever its case (a Windows
  // drive letter, a case-insensitive disk); a hand-over its focus handler then missed would
  // never fire. On Linux, where `/srv/App` and `/srv/app` are two windows, a focused `/srv/App`
  // window could take one meant for `/srv/app`: rare, and the session still opens.
  const key = (f: string) => trimSlash(normPath(f)).toLowerCase();
  const want = key(p.folder);
  return windowFolders.some((f) => key(f) === want);
}

export interface PendingDecision {
  /** The session to open in this window now, if any. */
  run: PendingOpen | null;
  /** Whether the stored value should be removed now (expired or unreadable). A value to run is
   * kept: the window removes it once the session opened (`deletePendingIf`). */
  clear: boolean;
}

/**
 * What a window should do with the stored pending open at activation. It takes only the stored
 * value, the clock and this window's folders: no CLI output, no session list. Resuming must work
 * on a host where the spacesheep CLI is missing or not signed in, and before any refresh.
 * A value for another window's folder stays until it expires or that window takes it.
 */
export function decidePending(raw: unknown, now: number, windowFolders: readonly string[]): PendingDecision {
  if (raw === undefined) return { run: null, clear: false }; // nothing stored; null = unreadable
  const p = parsePending(raw);
  if (!p) return { run: null, clear: true };
  const age = now - p.at;
  if (age < 0) return { run: null, clear: true };
  if (age >= PENDING_MAX_AGE_MS) return { run: null, clear: age >= PENDING_MAX_AGE_MS + PENDING_CLEAR_GRACE_MS };
  if (p.takenAt !== undefined && now - p.takenAt >= 0 && now - p.takenAt < PENDING_TAKEN_HOLD_MS) {
    return { run: null, clear: false }; // another window is on it
  }
  return pendingMatches(p, now, windowFolders) ? { run: p, clear: false } : { run: null, clear: false };
}

/** Whether a stored value is still this pending open (same session, same moment). */
export function samePending(raw: unknown, p: PendingOpen): boolean {
  const q = parsePending(raw);
  return q !== null && q.sessionId === p.sessionId && q.at === p.at && q.folder === p.folder;
}

/** The parts of the VS Code API `resumeWithRetry` drives, injected so it runs under `node --test`. */
export interface ResumeSteps {
  /** Start the Claude Code extension (`Extension.activate()`); throws or rejects when it can't. */
  activate: () => Promise<unknown>;
  /** Whether its open command is registered yet. */
  registered: () => Promise<boolean>;
  /** Run that command for the session; rejects when it fails. */
  run: () => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Resume a session handed over to this window: activate Claude Code first (waiting for its
 * command alone never starts it: nothing else in a fresh window may), then run its open
 * command, retrying while the command is not registered yet or fails. Resolves true once the
 * command ran, false when every try failed; never throws, so the caller can say why.
 */
export async function resumeWithRetry(steps: ResumeSteps, tries = 10, delayMs = 1000): Promise<boolean> {
  try {
    await steps.activate();
  } catch {
    // not installed in this extension host, or its activation failed: the command may still
    // come from another host, so poll for it anyway
  }
  for (let i = 0; i < tries; i++) {
    try {
      if (await steps.registered()) {
        await steps.run();
        return true;
      }
    } catch {
      // not ready yet: try again
    }
    if (i < tries - 1) await steps.sleep(delayMs);
  }
  return false;
}
