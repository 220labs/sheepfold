// `sheepfold-link`: one clickable line per session, for an agent to name a session in chat or a
// hand-over the way a pull request is named (src/sessionLink.ts has the line and the link).
//
//   node out/linkCli.js <id or uuid> [...]      (bin/sheepfold-link in a checkout)
//
// Where the title comes from, first that answers: spacesheep's list (the row Sheepfold shows), then
// `spacesheep sessions get` for a whole id older than the list, then this machine's Claude Code
// transcript (its first real prompt). A session in a confidential scope (`--confidential`,
// `SHEEPFOLD_CONFIDENTIAL`) never has its title printed, and with neither named, no title that only
// a transcript gives is printed: such a session is most often one its scope keeps off spacesheep.
// No `vscode`: `node --test` runs `main`
// with a stub CLI and a temp transcript folder.

import { execFile } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import { Session, expandHome, fallbackSessionUrl, isLocal, machineName, oneLine, parseSessions, resolveConfigDir, sessionLabel } from './model';
import { TranscriptIndex, readCliSettings } from './local';
import { EXTRA_SOURCES, cliEnv, readPages } from './pages';
import {
  DEFAULT_LINK_PORT,
  SessionRef,
  confidentialFromEnv,
  findSession,
  formatLine,
  hopUrl,
  isConfidential,
  matchRef,
  parseSessionRef,
} from './sessionLink';

export const USAGE = `usage: sheepfold-link [options] [<id> ...]

Prints one line per session: [<title>](<link>) · <id8> · <machine>
<id> is a session id, <source>:<id>, its first 8 characters, or a link this prints;
none: $CLAUDE_CODE_SESSION_ID, the session running this.

The link opens the session as a click on its Sheepfold row does, through Sheepfold's
link server on 127.0.0.1 (VS Code running Sheepfold 0.12 or later, on the reader's machine).

  --page               link to the session's spacesheep page instead
  --port <n>           the link server's port (default ${DEFAULT_LINK_PORT}; $SHEEPFOLD_LINK_PORT)
  --confidential <dir> a folder whose sessions' titles are never printed; repeat it
                       ($SHEEPFOLD_CONFIDENTIAL: folders separated as in PATH). With neither,
                       a title only this machine's transcript gives is not printed either;
                       SHEEPFOLD_CONFIDENTIAL=none prints those (empty counts as unset)
  --cli <path>         the spacesheep CLI (default: spacesheep on PATH; $SHEEPFOLD_CLI)
`;

export interface CliDeps {
  /** Runs the spacesheep CLI with these arguments; resolves its stdout. */
  run: (args: string[], timeoutMs?: number) => Promise<string>;
  env: NodeJS.ProcessEnv;
  home: string;
  hostname: string;
  out: (line: string) => void;
  err: (line: string) => void;
}

interface Options {
  refs: string[];
  page: boolean;
  port: number;
  confidential: string[];
  /**
   * Whether confidential folders were named at all (`--confidential`, SHEEPFOLD_CONFIDENTIAL naming
   * a folder, or SHEEPFOLD_CONFIDENTIAL=none). An empty value counts as unset, so a setup line whose
   * generator printed nothing fails closed, not open. Unnamed, a title that only this machine's transcript gives is not printed: such a
   * session is most often one kept off spacesheep for its scope, and nothing here can tell.
   */
  confidentialSet: boolean;
  cli: string;
}

export function parseArgs(argv: readonly string[], env: NodeJS.ProcessEnv): Options | { error: string } | { help: true } {
  const o: Options = {
    refs: [],
    page: false,
    port: Number(env.SHEEPFOLD_LINK_PORT || DEFAULT_LINK_PORT),
    confidential: env.SHEEPFOLD_CONFIDENTIAL?.trim() === 'none' ? [] : confidentialFromEnv(env.SHEEPFOLD_CONFIDENTIAL, path.delimiter),
    confidentialSet: false,
    cli: env.SHEEPFOLD_CLI || 'spacesheep',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    try {
      if (a === '-h' || a === '--help') return { help: true };
      else if (a === '--page') o.page = true;
      else if (a === '--port') o.port = Number(value());
      else if (a === '--confidential') {
        // An empty folder would resolve to the caller's own and pass every other title: refuse it.
        const v = value().trim();
        if (!v) throw new Error('--confidential needs a folder');
        o.confidential.push(v);
        o.confidentialSet = true;
      }
      else if (a === '--cli') o.cli = value();
      else if (a.startsWith('-')) return { error: `unknown option ${a}` };
      else o.refs.push(a);
    } catch (e) {
      return { error: (e as Error).message };
    }
  }
  // Set only by a folder named or the explicit word: `""` or `:` from a failed generator stays unset.
  o.confidentialSet = o.confidentialSet || o.confidential.length > 0 || env.SHEEPFOLD_CONFIDENTIAL?.trim() === 'none';
  if (!Number.isInteger(o.port) || o.port <= 0 || o.port > 65535) return { error: `not a port: ${o.port}` };
  // A relative folder is the caller's: compared against a session's absolute folder, it must be one.
  o.confidential = o.confidential.map((f) => (path.isAbsolute(f) || f.startsWith('~') ? f : path.resolve(f)));
  if (o.refs.length === 0 && env.CLAUDE_CODE_SESSION_ID) o.refs.push(env.CLAUDE_CODE_SESSION_ID);
  if (o.refs.length === 0) return { error: 'no session named, and $CLAUDE_CODE_SESSION_ID is not set' };
  return o;
}

/** What one ref resolved to, before it becomes a line. */
type Found =
  | { kind: 'session'; s: Session }
  | { kind: 'transcript'; id: string; source: string | null; title: string | null; cwd: string | null; spacesheep: boolean | null }
  | { kind: 'unknown'; id: string; source: string | null; spacesheep: boolean | null }
  | { kind: 'error'; message: string };

export async function main(argv: readonly string[], deps: CliDeps): Promise<number> {
  const parsed = parseArgs(argv, deps.env);
  if ('help' in parsed) {
    deps.out(USAGE.trimEnd());
    return 0;
  }
  if ('error' in parsed) {
    deps.err(`sheepfold-link: ${parsed.error}`);
    deps.err(USAGE.trimEnd());
    return 2;
  }
  const o = parsed;
  const cliSettings = readCliSettings(deps.env, deps.home);
  const index = new TranscriptIndex(resolveConfigDir({ processEnv: deps.env.CLAUDE_CONFIG_DIR, home: deps.home }));
  const here = machineName(deps.hostname, cliSettings.machine);

  // spacesheep's list once for every ref: the plain page and each other harness's own.
  let listed: Session[] = [];
  let reached = true;
  try {
    listed = parseSessions((await readPages(deps.run)).text).sessions;
  } catch (e) {
    reached = false;
    deps.err(`sheepfold-link: spacesheep not reached (${firstLine(e)}); titles come from this machine's transcripts`);
  }

  const resolve = async (ref: SessionRef): Promise<Found> => {
    const hits = matchRef(ref, listed);
    if (hits.length > 1) {
      return { kind: 'error', message: `${ref.id} names ${hits.length} sessions (${hits.map((s) => s.sessionId.slice(0, 13)).join(', ')}); give more of it` };
    }
    if (hits.length === 1) return { kind: 'session', s: hits[0] };
    // Older than the list, or kept off it: this machine's transcripts name a prefix's whole id.
    // Claude Code's transcripts only, and only names that are ids: a file name reaches the CLI's
    // command line (a shell on Windows) and the link.
    const claude = !ref.source || ref.source === 'claude-code';
    // A whole id is asked of spacesheep whatever its source; only a prefix needs this machine's transcripts.
    const ids = ref.whole ? [ref.id] : !claude ? [] : index.idsStartingWith(ref.id).filter((i) => parseSessionRef(i)?.whole);
    if (ids.length > 1) return { kind: 'error', message: `${ref.id} names ${ids.length} transcripts here; give more of it` };
    const id = ids[0] ?? null;
    // Asked by its whole id; whether spacesheep has it: true, false, or null when it did not answer.
    let spacesheep: boolean | null = reached ? false : null;
    if (id && reached) {
      // A Claude transcript here says which source has it: another source failing must not spoil the answer.
      const sources = ref.source ? [ref.source] : claude && index.info(id).found ? ['claude-code'] : ['claude-code', ...EXTRA_SOURCES];
      const l = await findSession(deps.run, id, sources);
      if (l.kind === 'found') return { kind: 'session', s: l.s };
      if (l.kind === 'failed') {
        spacesheep = null;
        deps.err(`sheepfold-link: spacesheep did not answer for ${id.slice(0, 8)} (${l.why})`);
      }
    }
    if (id) {
      const t = index.info(id);
      // Its name, else its first prompt.
      if (claude && t.found) return { kind: 'transcript', id, source: ref.source, title: t.title || t.firstUser, cwd: t.cwd ?? null, spacesheep };
    }
    if (ref.whole) return { kind: 'unknown', id: ref.id, source: ref.source, spacesheep };
    return {
      kind: 'error',
      message: reached
        ? `no session starts with ${ref.id}, on spacesheep or in this machine's transcripts`
        : `no transcript here starts with ${ref.id}, and spacesheep was not reached`,
    };
  };

  let failed = false;
  for (const text of o.refs) {
    const ref = parseSessionRef(text);
    if (!ref) {
      deps.err(`sheepfold-link: not a session id: ${text}`);
      failed = true;
      continue;
    }
    const f = await resolve(ref);
    if (f.kind === 'error') {
      deps.err(`sheepfold-link: ${f.message}`);
      failed = true;
      continue;
    }
    deps.out(lineFor(f, o, { index, home: deps.home, hostname: deps.hostname, cliMachine: cliSettings.machine, here, siteOrigin: cliSettings.appOrigin }));
  }
  return failed ? 1 : 0;
}

interface LineContext {
  index: TranscriptIndex;
  home: string;
  hostname: string;
  cliMachine: string | null;
  /** This machine as the session list names it. */
  here: string;
  siteOrigin: string | null;
}

function lineFor(f: Exclude<Found, { kind: 'error' }>, o: Options, c: LineContext): string {
  const hop = (id: string, source: string | null = null) => (o.page ? null : hopUrl(id, o.port, source));
  if (f.kind === 'session') {
    const s = f.s;
    // A row from this machine: its transcript names a nameless row, as Sheepfold's row does.
    const local = isLocal(s.machine, c.hostname, [], c.cliMachine);
    const t = local ? c.index.info(s.sessionId, s.cwd ? expandHome(s.cwd, c.home) : null) : null;
    const page = fallbackSessionUrl(s, { mirrorUrl: '', remoteSessionPath: '/sessions/{source}/{id}', siteOrigin: c.siteOrigin ?? '' });
    const title = sessionLabel(s, t?.firstUser);
    // The label came from the transcript alone: hidden unless confidential folders were named.
    const fromTranscript = title !== sessionLabel(s);
    return formatLine({
      title,
      id: s.sessionId,
      machine: s.machine ?? c.here,
      confidential: isConfidential(s.cwd ?? t?.cwd ?? null, o.confidential, c.home) || (fromTranscript && !o.confidentialSet),
      onSpacesheep: true,
      link: o.page ? page : hop(s.sessionId, s.source),
    });
  }
  return formatLine({
    title: f.kind === 'transcript' && f.title ? oneLine(f.title) : null,
    id: f.id,
    machine: f.kind === 'transcript' ? c.here : null,
    confidential:
      f.kind === 'transcript' && (!o.confidentialSet || isConfidential(f.cwd, o.confidential, c.home)),
    // Unasked, spacesheep may list it after all: the line must not say it does not.
    onSpacesheep: f.spacesheep,
    link: hop(f.id, f.source),
  });
}

function firstLine(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).split('\n')[0].trim();
}

/** The spacesheep CLI as a child process; a `.cmd` shim on Windows runs through the shell. */
export function runSpacesheep(cli: string, home: string): CliDeps['run'] {
  const program = expandHome(cli, home);
  const win = process.platform === 'win32';
  return (args, timeoutMs = 20_000) =>
    new Promise((resolve, reject) => {
      const command = win ? [`"${program.replace(/"/g, '')}"`, ...args].join(' ') : program;
      execFile(command, win ? [] : args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true, shell: win, env: cliEnv(process.env) }, (err, stdout, stderr) => {
        if (err) reject(new Error(String(stderr).trim().split('\n')[0] || err.message));
        else resolve(String(stdout));
      });
    });
}

if (require.main === module) {
  const env = process.env;
  const opts = parseArgs(process.argv.slice(2), env);
  const cli = 'cli' in opts ? opts.cli : env.SHEEPFOLD_CLI || 'spacesheep';
  void main(process.argv.slice(2), {
    run: runSpacesheep(cli, os.homedir()),
    env,
    home: os.homedir(),
    hostname: os.hostname(),
    out: (l) => process.stdout.write(l + '\n'),
    err: (l) => process.stderr.write(l + '\n'),
  }).then((code) => {
    process.exitCode = code;
  });
}
