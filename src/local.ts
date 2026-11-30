// The filesystem side of Sheepfold: where Claude Code keeps a session's transcript, and whether
// it holds a real user message. Node's fs only (no `vscode`), so `node --test` covers it against
// a temp directory. `classify` in model.ts takes these functions as injected parts.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { samePending } from './model';
import type { LiveSession, PendingOpen, TranscriptInfo } from './model';

/** Scan this much of a transcript for the first user message. */
export const SCAN_LIMIT = 512 * 1024;
const CHUNK = 64 * 1024;
/**
 * Keep this much of the first user message: a label shows 60 characters, and a first prompt can
 * be a pasted file, held in memory for every session in the list.
 */
export const FIRST_USER_MAX = 200;

export interface CliSettings {
  /** The name the CLI reports this host under (`connect <key> <name>`, `--machine`); null: the hostname. */
  machine: string | null;
  /** The web app's origin when it is not spacesheep.dev; null: the default. */
  appOrigin: string | null;
}

/**
 * The two settings Sheepfold shares with the spacesheep CLI, read as the CLI reads them: its
 * config in `$SPACESHEEP_CONFIG_DIR`, else `$XDG_CONFIG_HOME/spacesheep`, else
 * `~/.config/spacesheep`; `$SPACESHEEP_APP_ORIGIN` over the file's `appOrigin`. Only these two
 * fields are read out of the file; the key beside them never leaves this function.
 */
export function readCliSettings(env: NodeJS.ProcessEnv, home: string): CliSettings {
  const dir = env.SPACESHEEP_CONFIG_DIR || path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'spacesheep');
  let file: { machine?: unknown; appOrigin?: unknown } = {};
  try {
    file = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')) ?? {};
  } catch {
    // no config: the CLI's defaults
  }
  // Exactly as the CLI takes them: untrimmed (it reports the machine as saved), one trailing
  // slash off the origin.
  const pick = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
  const origin = pick(env.SPACESHEEP_APP_ORIGIN) ?? pick(file.appOrigin);
  return { machine: pick(file.machine), appOrigin: origin ? origin.replace(/\/$/, '') : null };
}

export function dirExists(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Text of a transcript user line's message: a string, or the text parts of a content array. */
function userText(line: Record<string, unknown>): string {
  const msg = line.message as { content?: unknown } | undefined;
  const c = msg?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((part) => {
        const p = part as { type?: unknown; text?: unknown } | null;
        return p && p.type === 'text' && typeof p.text === 'string' ? p.text : '';
      })
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

// Slash-command bookkeeping lines are user lines but make a poor label.
function isCommandNoise(text: string): boolean {
  return /^\s*<(command-|local-command)/.test(text);
}

/** At most `max` UTF-16 units, never half a surrogate pair. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

const USER_TYPE = /"type"\s*:\s*"user"/;
const ENTRYPOINT = /"entrypoint"\s*:\s*"([^"]*)"/;
/** A JSON string value, escapes included, so a folder with a quote or a backslash reads whole. */
const CWD = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/;

const CUSTOM_TITLE = /"customTitle"\s*:\s*("(?:[^"\\]|\\.)*")/;

/** The value of the JSON string field `re` captures (the folder, the name), escapes read; else null. */
function stringField(text: string, re: RegExp = CWD): string | null {
  const m = re.exec(text);
  if (!m) return null;
  try {
    const v: unknown = JSON.parse(m[1]);
    return typeof v === 'string' && v !== '' ? v : null;
  } catch {
    return null;
  }
}

/**
 * Scan the first SCAN_LIMIT bytes for a user line that is not `isMeta`. `firstUser` is the first
 * such line with usable text. A file bigger than the limit with nothing found in it is assumed to
 * hold a message (an oversized early line must not hide a real session).
 */
export function scanTranscript(file: string): TranscriptInfo {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return { found: false, hasUser: false, firstUser: null, entrypoint: null, cwd: null, title: null };
  }
  let hasUser = false;
  let firstUser: string | null = null;
  let entrypoint: string | null = null;
  let cwd: string | null = null;
  let title: string | null = null;
  const handle = (text: string): boolean => {
    if (entrypoint === null) entrypoint = ENTRYPOINT.exec(text)?.[1] ?? null;
    if (cwd === null) cwd = stringField(text);
    // The newest name before the first prompt: a rename appends a line, so a later one wins.
    title = stringField(text, CUSTOM_TITLE) ?? title;
    if (!USER_TYPE.test(text)) return false;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return false;
    }
    if (obj.type !== 'user' || obj.isMeta === true) return false;
    hasUser = true;
    const t = userText(obj);
    if (t && !isCommandNoise(t)) {
      firstUser = clip(t.replace(/\s+/g, ' ').trim(), FIRST_USER_MAX);
      return true; // got everything we want
    }
    return false;
  };
  try {
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(CHUNK);
    let leftover: Buffer = Buffer.alloc(0);
    let read = 0;
    let done = false;
    while (!done && read < SCAN_LIMIT) {
      const n = fs.readSync(fd, buf, 0, Math.min(CHUNK, SCAN_LIMIT - read), read);
      if (n <= 0) break;
      read += n;
      const data = Buffer.concat([leftover, buf.subarray(0, n)]);
      const cut = data.lastIndexOf(0x0a);
      if (cut < 0) {
        leftover = data;
        continue;
      }
      for (const line of data.subarray(0, cut).toString('utf8').split('\n')) {
        if (line && handle(line)) {
          done = true;
          break;
        }
      }
      leftover = data.subarray(cut + 1);
    }
    // The tail after the last newline is a whole line only if we reached the end of the file.
    if (!done && read >= size && leftover.length) handle(leftover.toString('utf8'));
    if (!hasUser && size > SCAN_LIMIT) hasUser = true;
  } catch {
    // unreadable: report what we have
  } finally {
    fs.closeSync(fd);
  }
  return { found: true, hasUser, firstUser, entrypoint, cwd, title };
}

/** A Claude Code line's effort: `{ "type": "assistant", "effort": "high", … }`. */
function claudeTurnEffort(line: unknown): string | null {
  const o = line as { type?: unknown; effort?: unknown } | null;
  return o && typeof o === 'object' && o.type === 'assistant' && typeof o.effort === 'string' ? o.effort : null;
}

/** A Codex rollout line's effort: `{ "type": "turn_context", "payload": { "effort": "high" } }`. */
export function codexTurnEffort(line: unknown): string | null {
  const o = line as { type?: unknown; payload?: { effort?: unknown } | null } | null;
  return o && typeof o === 'object' && o.type === 'turn_context' && typeof o.payload?.effort === 'string' ? o.payload.effort : null;
}

/** How much of a transcript's end is read first for its effort. */
export const TAIL_LIMIT = 64 * 1024;
/**
 * How far the read widens (doubling from TAIL_LIMIT) when the tail held no assistant turn: a
 * single tool result or attachment line can run past 100 KB and hide the turn before it.
 */
export const TAIL_MAX = 1024 * 1024;

/**
 * The effort of a transcript's newest assistant turn: Claude Code writes a top-level `effort`
 * (`high`, `xhigh`, …) on every `"type":"assistant"` line, set per turn, so the last one counts.
 * Reads the last TAIL_LIMIT bytes, doubling up to TAIL_MAX while no assistant line with one is
 * found, and parses whole lines from the end; never a regex over the text, since a tool's input
 * inside a line can hold an `effort` key of its own. Null: no readable file, or no assistant
 * line with one in the last TAIL_MAX bytes.
 */
export function tailEffort(file: string, read: (line: unknown) => string | null = claudeTurnEffort): string | null {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const size = fs.fstatSync(fd).size;
    for (let limit = TAIL_LIMIT; ; limit *= 2) {
      // From one byte before the window, so the first piece is the cut line's end, or empty
      // when the window starts on a line boundary; either way it is dropped below.
      const start = Math.max(0, size - limit - 1);
      const buf = Buffer.alloc(size - start);
      let got = 0;
      while (got < buf.length) {
        const n = fs.readSync(fd, buf, got, buf.length - got, start + got);
        if (n <= 0) break;
        got += n;
      }
      const lines = buf.subarray(0, got).toString('utf8').split('\n');
      if (start > 0) lines.shift();
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line) continue;
        let obj: unknown;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        const effort = read(obj);
        if (effort) return effort;
      }
      if (start === 0 || limit >= TAIL_MAX) return null;
    }
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/** Where Codex keeps its rollouts: `sessions` in `$CODEX_HOME`, else in `.codex` in the home folder. */
export function codexSessionsDir(env: NodeJS.ProcessEnv, home: string): string {
  return path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions');
}

/** `<root>/YYYY/MM/DD` for each day a rollout started around `at` could be filed under. */
function rolloutDays(root: string, at: number): string[] {
  const pad = (n: number) => String(n).padStart(2, '0');
  // Codex files by the local date of the machine that ran it; a day either side covers a clock
  // this process reads in another zone.
  return [0, -1, 1].map((d) => {
    const t = new Date(at + d * 86_400_000);
    return path.join(root, String(t.getFullYear()), pad(t.getMonth() + 1), pad(t.getDate()));
  });
}

/**
 * Efforts of Codex sessions on this machine, from the rollout each one writes
 * (`rollout-<time>-<session id>.jsonl`). A session's file is looked for in the days around its
 * start and kept once found; its tail is read again only when its size changed, as `effort` does
 * for Claude Code's.
 */
export class CodexEfforts {
  private files = new Map<string, string>();
  private efforts = new Map<string, { size: number; effort: string | null }>();
  // When each id was last looked for in vain: a rollout can appear after its row, so a miss is
  // retried, but not on every refresh (three directory listings a row, on the extension host).
  private misses = new Map<string, number>();

  constructor(
    private readonly root: string,
    private readonly retryMs = 5 * 60_000,
    private readonly clock: () => number = Date.now,
  ) {}

  private locate(sessionId: string, startedAt: number): string | null {
    const known = this.files.get(sessionId);
    if (known) return known;
    if (startedAt <= 0) return null;
    const missed = this.misses.get(sessionId);
    if (missed !== undefined && this.clock() - missed < this.retryMs) return null;
    const suffix = `-${sessionId}.jsonl`;
    for (const day of rolloutDays(this.root, startedAt)) {
      let names: string[];
      try {
        names = fs.readdirSync(day);
      } catch {
        continue;
      }
      const name = names.find((n) => n.endsWith(suffix));
      if (name) {
        const file = path.join(day, name);
        this.files.set(sessionId, file);
        this.misses.delete(sessionId);
        return file;
      }
    }
    this.misses.set(sessionId, this.clock());
    return null;
  }

  effort(sessionId: string, startedAt: number): string | null {
    const file = this.locate(sessionId, startedAt);
    if (!file) return null;
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      this.files.delete(sessionId);
      return null;
    }
    const prev = this.efforts.get(file);
    if (prev && prev.size === size) return prev.effort;
    const effort = tailEffort(file, codexTurnEffort) ?? prev?.effort ?? null;
    this.efforts.set(file, { size, effort });
    return effort;
  }
}

/**
 * The folder name Claude Code keeps a cwd's transcripts under, `<configDir>/projects/<name>`:
 * every character but an ASCII letter or digit becomes `-` (`/a/b_c` → `-a-b-c`, `C:\\x` →
 * `C--x`). A very long cwd is shortened by Claude Code in a way not reproduced here; that lookup
 * misses and the listing finds it.
 */
export function projectDirName(cwd: string): string {
  return cwd.replace(/(.)[\\/]+$/, '$1').replace(/[^A-Za-z0-9]/g, '-');
}

const NOT_FOUND: TranscriptInfo = { found: false, hasUser: false, firstUser: null, entrypoint: null, cwd: null, title: null };

interface Scan {
  mtimeMs: number;
  size: number;
  info: TranscriptInfo;
  /** Appending cannot change it: the first user message was found, or the scan read its limit. */
  finished: boolean;
}

/**
 * Finds `<configDir>/projects/<encoded dir>/<id>.jsonl` and scans it. Where it looks, cheapest
 * first: the path it found last time, then the folder the session's cwd encodes to, and only
 * then a listing of every project folder, built at most once per `reset()` (call it at each
 * refresh). A scan is cached per path and redone when the file changes, except a finished one
 * (see `Scan`), kept while the file only grows: Claude Code appends to a transcript, and a
 * working session's grows at every turn. Entries not looked up between two resets are dropped.
 */
export class TranscriptIndex {
  private byId: Map<string, string> | null = null;
  /** id → transcript path, from earlier lookups. */
  private known = new Map<string, string>();
  private scans = new Map<string, Scan>();
  private touched = new Set<string>();
  /** path → the size an effort was read at, and what it was. */
  private efforts = new Map<string, { size: number; effort: string | null }>();
  /** How many listings, scans and tail reads ran; for tests. */
  readonly stats = { listings: 0, scans: 0, tails: 0 };

  constructor(private configDir: string) {}

  setConfigDir(dir: string): void {
    if (dir !== this.configDir) {
      this.configDir = dir;
      this.scans.clear();
      this.known.clear();
      this.efforts.clear();
    }
    this.reset();
  }

  reset(): void {
    this.byId = null;
    for (const file of [...this.scans.keys()]) if (!this.touched.has(file)) this.scans.delete(file);
    for (const file of [...this.efforts.keys()]) if (!this.touched.has(file)) this.efforts.delete(file);
    for (const [id, file] of [...this.known]) if (!this.touched.has(file)) this.known.delete(id);
    this.touched.clear();
  }

  private list(): Map<string, string> {
    if (this.byId) return this.byId;
    this.stats.listings++;
    const map = new Map<string, string>();
    const root = path.join(this.configDir, 'projects');
    let dirs: string[] = [];
    try {
      dirs = fs.readdirSync(root);
    } catch {
      // no projects dir: nothing found
    }
    for (const d of dirs) {
      let files: string[];
      try {
        files = fs.readdirSync(path.join(root, d));
      } catch {
        continue; // a plain file, or unreadable
      }
      for (const f of files) {
        if (f.endsWith('.jsonl')) {
          const id = f.slice(0, -'.jsonl'.length);
          if (!map.has(id)) map.set(id, path.join(root, d, f));
        }
      }
    }
    this.byId = map;
    return map;
  }

  private locate(sessionId: string, cwd: string | null): { file: string; st: fs.Stats } | null {
    // An id names a file here only when it is a plain name: `../` would read outside projects/.
    const direct = cwd && /^[\w-]+$/.test(sessionId) ? path.join(this.configDir, 'projects', projectDirName(cwd), `${sessionId}.jsonl`) : null;
    for (const file of [this.known.get(sessionId), direct]) {
      const st = file ? statFile(file) : null;
      if (file && st) {
        this.known.set(sessionId, file);
        return { file, st };
      }
    }
    this.known.delete(sessionId);
    const listed = this.list().get(sessionId);
    const st = listed ? statFile(listed) : null;
    if (!listed || !st) return null;
    this.known.set(sessionId, listed);
    return { file: listed, st };
  }

  /** Read the folders again at the next lookup that needs a listing; every cache else stays. */
  relist(): void {
    this.byId = null;
  }

  /** Every transcript id that starts with `prefix` (case ignored), from one listing. */
  idsStartingWith(prefix: string): string[] {
    const p = prefix.toLowerCase();
    return [...this.list().keys()].filter((id) => id.toLowerCase().startsWith(p));
  }

  /** The transcript's path, or null. `cwd`: the session's folder, home expanded. */
  find(sessionId: string, cwd: string | null = null): string | null {
    return this.locate(sessionId, cwd)?.file ?? null;
  }

  info(sessionId: string, cwd: string | null = null): TranscriptInfo {
    const hit = this.locate(sessionId, cwd);
    if (!hit) return NOT_FOUND;
    const { file, st } = hit;
    this.touched.add(file);
    const prev = this.scans.get(file);
    if (prev && ((prev.mtimeMs === st.mtimeMs && prev.size === st.size) || (prev.finished && st.size >= prev.size))) {
      return prev.info;
    }
    this.stats.scans++;
    const info = scanTranscript(file);
    // The file only grows, so past SCAN_LIMIT bytes the scan has read all it ever will (at exactly
    // the limit, `scanTranscript` has not yet counted the rest as a user line).
    const finished = info.found && (info.firstUser !== null || st.size > SCAN_LIMIT);
    this.scans.set(file, { mtimeMs: st.mtimeMs, size: st.size, info, finished });
    return info;
  }

  /**
   * The effort of the session's newest turn (see `tailEffort`), null when its transcript is not
   * here. Rows re-render every 20 s, so the tail is read again only when the file's size changed.
   */
  effort(sessionId: string, cwd: string | null = null): string | null {
    const hit = this.locate(sessionId, cwd);
    if (!hit) return null;
    const { file, st } = hit;
    this.touched.add(file);
    const prev = this.efforts.get(file);
    if (prev && prev.size === st.size) return prev.effort;
    this.stats.tails++;
    // A file that only grew keeps its last known effort when the new tail finds none.
    const effort = tailEffort(file) ?? (prev && st.size > prev.size ? prev.effort : null);
    this.efforts.set(file, { size: st.size, effort });
    return effort;
  }
}

function statFile(file: string): fs.Stats | null {
  try {
    const st = fs.statSync(file);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Child links: which session started which. Any launcher that starts a session for another one
// writes `~/.sheepfold/children/<child session id>.json` holding `{"parent": "<session id>"}`
// on the machine where the parent runs. Sheepfold only reads them; the launcher owns pruning.

export function childLinksDir(home: string): string {
  return path.join(home, '.sheepfold', 'children');
}

const LINK_FILE = /^([A-Za-z0-9_-]{1,128})\.json$/;

/**
 * child id → parent id, from the link files. A file is read once and cached by name, mtime and
 * size, so a refresh costs one directory listing and a stat per file. An unreadable or malformed
 * file is skipped and never cached: a launcher caught mid-write leaves a half file whose mtime
 * may not move again within the clock's resolution, and a cached failure would hide its link.
 */
export class ChildLinks {
  private cache = new Map<string, { mtimeMs: number; size: number; parent: string }>();

  constructor(private readonly dir: string) {}

  read(): Map<string, string> {
    const out = new Map<string, string>();
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return out; // no directory: no links
    }
    const seen = new Set<string>();
    for (const name of names) {
      const m = LINK_FILE.exec(name);
      if (!m) continue;
      seen.add(name);
      const file = path.join(this.dir, name);
      const st = statFile(file);
      if (!st) continue;
      let hit = this.cache.get(name);
      if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
        const parent = parseChildLink(readText(file));
        hit = parent ? { mtimeMs: st.mtimeMs, size: st.size, parent } : undefined;
        if (hit) this.cache.set(name, hit);
        else this.cache.delete(name);
      }
      if (hit && hit.parent !== m[1]) out.set(m[1], hit.parent);
    }
    for (const name of [...this.cache.keys()]) if (!seen.has(name)) this.cache.delete(name);
    return out;
  }
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** The `parent` of a link file's JSON, or null. */
export function parseChildLink(text: string): string | null {
  try {
    const v = JSON.parse(text) as { parent?: unknown } | null;
    return v && typeof v.parent === 'string' && v.parent.trim() !== '' ? v.parent.trim() : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// The pending-open hand-over: a file on the host where the target window's extension runs.
// (VS Code's globalState is per profile, and a new window may open in another profile.)

export function pendingFile(home: string): string {
  return path.join(home, '.sheepfold', 'pending.json');
}

/** Write the pending open atomically (tmp + rename), creating `~/.sheepfold`. */
export function writePending(home: string, p: PendingOpen): void {
  const file = pendingFile(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(p));
  fs.renameSync(tmp, file);
}

/** The file's parsed JSON; undefined when there is none, null when it is unreadable. */
export function readPending(home: string): unknown {
  let text: string;
  try {
    text = fs.readFileSync(pendingFile(home), 'utf8');
  } catch {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function deletePending(home: string): void {
  try {
    fs.unlinkSync(pendingFile(home));
  } catch {
    // already gone
  }
}

/**
 * Delete the pending open only if it is still `p`: a newer click may have replaced it, and that
 * one belongs to its own window. Returns whether it was there to delete.
 */
export function deletePendingIf(home: string, p: PendingOpen): boolean {
  if (!samePending(readPending(home), p)) return false;
  deletePending(home);
  return true;
}

/** What the remote runs to store the pending open; the JSON arrives on stdin. */
export const REMOTE_WRITE_COMMAND =
  'mkdir -p ~/.sheepfold && cat > ~/.sheepfold/pending.json.tmp && mv ~/.sheepfold/pending.json.tmp ~/.sheepfold/pending.json';

/**
 * Write the pending open on another host over ssh (key access only: BatchMode never prompts).
 * Rejects with the first line of ssh's error. `sshCommand` is injectable for tests.
 */
export function writePendingOverSsh(sshHost: string, p: PendingOpen, sshCommand = 'ssh'): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!sshHost || sshHost.startsWith('-')) {
      reject(new Error(`invalid ssh host "${sshHost}"`));
      return;
    }
    const child = execFile(
      sshCommand,
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', sshHost, REMOTE_WRITE_COMMAND],
      { timeout: 20_000, windowsHide: true },
      (err, _stdout, stderr) => {
        if (!err) {
          resolve();
          return;
        }
        const line = String(stderr).split(/\r?\n/).map((l) => l.trim()).find(Boolean);
        const notFound = (err as NodeJS.ErrnoException).code === 'ENOENT';
        reject(new Error(line ?? (notFound ? 'ssh not found' : err.message)));
      },
    );
    // A missing ssh surfaces through the callback; a closed pipe must not throw here.
    child.stdin?.on('error', () => {});
    child.stdin?.end(JSON.stringify(p));
  });
}

/** What one read of the registries found: the sessions with a running process, and the registries read. */
export interface LiveRead {
  sessions: Map<string, LiveSession>;
  /** Each registry read this time, by its real path. */
  registries: Set<string>;
}

/**
 * Each pid's start time as Claude Code writes `procStart` (`ps -o lstart=` in UTC), from one `ps`
 * call; null where there is no `ps` (Windows) or it failed, and then no entry is checked.
 */
export function processStarts(pids: readonly number[]): Map<number, string> | null {
  if (pids.length === 0 || process.platform === 'win32') return pids.length === 0 ? new Map() : null;
  let out: string;
  try {
    out = execFileSync('ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, // as Claude Code writes it: lstart is localized
      timeout: 5000,
    });
  } catch (e) {
    // ps exits 1 when some pid has no process; what it printed still holds for the rest. A timeout,
    // a kill, or an exit that printed no process says nothing.
    const err = e as { stdout?: unknown; status?: unknown; signal?: unknown };
    if (typeof err.stdout !== 'string' || typeof err.status !== 'number' || err.signal) return null;
    if (!/^\s*\d+\s+\S/m.test(err.stdout)) return null;
    out = err.stdout;
  }
  const starts = new Map<number, string>();
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) starts.set(Number(m[1]), m[2].replace(/\s+/g, ' '));
  }
  return starts;
}

/**
 * The Claude Code sessions with a running process on this machine, from the registry Claude Code
 * keeps for itself: `<config>/sessions/<pid>.json`, one file a process (`pid`, `sessionId`,
 * `status`, `startedAt`, `procStart`), removed as it exits (2.1.33x; read 2026-11-25, not a
 * documented format). `status` is taken when busy, idle or waiting (a dialog or input it waits on
 * the person for; read from 2.1.332's source); others (shell) read as null.
 * An entry counts only while its own process runs: its `procStart` must match the pid's real start,
 * or a new process has taken a dead one's pid; without a `procStart` to match, one from before this
 * boot (`startedAt`) is a leftover. A parked one (`parkedJobId`: the window that moved its session to a
 * background job) is written by its own live process, so it counts, with no status.
 * Null when no registry could be read, or when a file did not parse (half-written mid-update): its
 * session is unknown, so this read says nothing. Several config folders may share one registry;
 * each is read once.
 */
export function readLiveSessions(
  configDirs: readonly string[],
  alive: (pid: number) => boolean = pidAlive,
  bootAt: number = Date.now() - os.uptime() * 1000,
  startsOf: (pids: readonly number[]) => Map<number, string> | null = processStarts,
): LiveRead | null {
  type Entry = { pid: number; sessionId: string; status: LiveSession['status']; procStart: string | null; startedAt: number | null; registry: string };
  const entries: Entry[] = [];
  const registries = new Set<string>();
  for (const dir of configDirs) {
    const reg = path.join(dir, 'sessions');
    let real: string;
    let names: string[];
    try {
      real = fs.realpathSync(reg);
      if (registries.has(real)) continue;
      names = fs.readdirSync(real).filter((n) => n.endsWith('.json'));
    } catch {
      continue;
    }
    registries.add(real);
    for (const name of names) {
      let entry: { pid?: unknown; sessionId?: unknown; status?: unknown; startedAt?: unknown; procStart?: unknown; parkedJobId?: unknown } | null;
      try {
        entry = JSON.parse(fs.readFileSync(path.join(real, name), 'utf8'));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; // gone since the listing
        return null;
      }
      if (!entry || typeof entry.sessionId !== 'string' || typeof entry.pid !== 'number') continue;
      if (!alive(entry.pid)) continue;
      entries.push({
        pid: entry.pid,
        sessionId: entry.sessionId,
        // Parked: the window that moved its session to a background job. Its process still runs, so it
        // counts, with no status (the work's own is the background job's). Claude Code's own holder
        // lookup skips it; here, skipping it would judge a moved session lost.
        status: entry.parkedJobId !== undefined ? null : entry.status === 'busy' || entry.status === 'idle' || entry.status === 'waiting' ? entry.status : null,
        procStart: typeof entry.procStart === 'string' ? entry.procStart.replace(/\s+/g, ' ').trim() : null,
        startedAt: typeof entry.startedAt === 'number' ? entry.startedAt : null,
        registry: real,
      });
    }
  }
  if (registries.size === 0) return null;
  const starts = entries.some((e) => e.procStart !== null) ? startsOf(entries.map((e) => e.pid)) : null;
  const sessions = new Map<string, LiveSession>();
  for (const e of entries) {
    const proven = starts !== null && e.procStart !== null;
    if (proven && starts!.get(e.pid) !== e.procStart) continue;
    // Without a matched procStart, an entry from before this boot is a leftover. With one, the clock is
    // not asked: a VM's wall clock can step after a resume while its uptime does not.
    if (!proven && e.startedAt !== null && e.startedAt < bootAt) continue;
    sessions.set(e.sessionId, { status: e.status, registry: e.registry });
  }
  return { sessions, registries };
}

/**
 * Whether a process runs: signal 0 checks without sending. EPERM is another user's process, which
 * a registry in this user's own home never names, so it reads as gone (as Claude Code reads it).
 */
export function pidAlive(pid: number): boolean {
  if (pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
