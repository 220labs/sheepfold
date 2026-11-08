// The link to the Regatta extension (`220labs.regatta`, built in the regatta repo's helm module):
// helm's notes on Sheepfold's session rows come from its exports. The two extensions find each
// other at run time and neither names the other in `extensionDependencies`; each is whole alone.
// Without Regatta no row carries a helm word. The contract is apiVersion 1 on each side (README,
// section Regatta): an older or newer Regatta is used
// as absent, never half-used. Pure: never imports `vscode` (extension.ts hands in the host), so
// `node --test` covers it.

export const REGATTA_ID = '220labs.regatta';
/**
 * Whether `220labs.regatta` is on the Marketplace and Open VSX. While it is not, every offer to add it
 * (the walkthrough step, Add regatta… in the palette and the view's overflow, the welcome's Get Regatta)
 * stays hidden: it would open a listing that does not exist (0.11.2).
 * Flip it in the release after Regatta's listing reads back on both stores.
 */
export const REGATTA_LISTED = false;
export const API_VERSION = 1;

/** What helm says about one of Sheepfold's session rows: a stall or a wait on the board, or a skipper. */
export interface HelmNote {
  kind: 'stall' | 'waiting' | 'skipper';
  /** A word for the row's description; empty for none. */
  word: string;
  /** A line for the row's tooltip. */
  line: string;
}

/** Something to stop listening with (vscode.Disposable's shape). */
export interface Disposable {
  dispose(): unknown;
}

/** An event as vscode.Event<void> is one: subscribe with a listener, get a Disposable back. */
export type Event = (listener: () => unknown) => Disposable;

/** What Regatta's `activate()` returns, apiVersion 1. */
export interface RegattaApi {
  readonly apiVersion: 1;
  helmNotes(): ReadonlyMap<string, HelmNote>;
  onDidChangeHelmNotes: Event;
}

/** What a RegattaApi 1 must carry, each a function (an event is one too). */
const REGATTA_MEMBERS = ['helmNotes', 'onDidChangeHelmNotes'];

/** A peer extension as `vscode.extensions.getExtension` gives it. */
export interface PeerExtension {
  readonly isActive: boolean;
  readonly exports: unknown;
  activate(): PromiseLike<unknown>;
}

/** What the link needs from VS Code; extension.ts passes the real one, the tests a fake. */
export interface LinkHost {
  /** Undefined when the extension is not installed (or disabled). */
  getExtension(id: string): PeerExtension | undefined;
  log(level: 'info' | 'warn', line: string): void;
}

/**
 * A peer extension's exports when they speak the API version this one was written against, else
 * null. Regatta reads Sheepfold's exports the same way.
 */
// The parameter and the local below are never named `exports`: compiled to CommonJS, that name
// would shadow the module's own, and API_VERSION would be read from the peer's object.
export function apiOf<T>(peer: unknown, version: number): T | null {
  if (!peer || typeof peer !== 'object') return null;
  return (peer as { apiVersion?: unknown }).apiVersion === version ? (peer as T) : null;
}

/** Every named member of a peer's exports is a function: an API that says its version but lacks part of it is not used. */
export function hasMembers(api: object, members: readonly string[]): boolean {
  return members.every((m) => typeof (api as Record<string, unknown>)[m] === 'function');
}

/** Two sets of helm's notes say the same: the same sessions, each with the same kind, word and line. */
export function sameNotes(a: ReadonlyMap<string, HelmNote>, b: ReadonlyMap<string, HelmNote>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, n] of a) {
    const m = b.get(id);
    if (!m || m.kind !== n.kind || m.word !== n.word || m.line !== n.line) return false;
  }
  return true;
}

const NONE: ReadonlyMap<string, HelmNote> = new Map();

/**
 * Sheepfold's side of the link. `look()` finds Regatta (at activation, and again on every
 * `vscode.extensions.onDidChange`), activates it and keeps its notes; `onChange` runs whenever
 * the notes or `installed` change. Never awaited inside activate(): Regatta looks for Sheepfold
 * the same way, and two activations each awaiting the other's would wait for ever.
 */
export class RegattaLink {
  /** Regatta is installed and activated, whatever API it speaks: the `sheepfold.regatta` context key. */
  installed = false;
  private api: RegattaApi | null = null;
  private subscription: Disposable | undefined;
  private current: ReadonlyMap<string, HelmNote> = NONE;
  // A generation, so a slow lookup started before a later one never overwrites its answer.
  private lookups = 0;
  // The first answer is logged whatever it is, so the log says which build and what it found.
  private answered = false;
  // One log line per distinct failure: a peer that throws on every read would fill the log.
  private readonly said = new Set<string>();

  constructor(
    private readonly host: LinkHost,
    private readonly onChange: () => void,
  ) {}

  /** Helm's notes by session id; empty without a Regatta that speaks apiVersion 1. */
  get notes(): ReadonlyMap<string, HelmNote> {
    return this.current;
  }

  /** Regatta is there and speaks apiVersion 1. */
  get linked(): boolean {
    return this.api !== null;
  }

  async look(): Promise<void> {
    const mine = ++this.lookups;
    const ext = this.host.getExtension(REGATTA_ID);
    let installed = false;
    let found: RegattaApi | null = null;
    if (ext) {
      try {
        // Always activate(), never `isActive ? exports`: an extension whose activation failed
        // counts as active with no exports, and only activate() rejects again for it.
        const peer = await ext.activate();
        installed = true;
        found = apiOf<RegattaApi>(peer, API_VERSION);
        if (!found) this.say('info', 'regatta: installed, but not apiVersion 1; used as absent');
        else if (!hasMembers(found, REGATTA_MEMBERS)) {
          this.say('warn', 'regatta: says apiVersion 1 but lacks part of it; used as absent');
          found = null;
        }
      } catch (e) {
        this.say('warn', `regatta: did not activate: ${message(e)}`);
      }
    }
    if (mine !== this.lookups) return;
    this.set(installed, found);
  }

  dispose(): void {
    this.lookups++;
    this.subscription?.dispose();
    this.subscription = undefined;
    this.api = null;
  }

  private set(installed: boolean, api: RegattaApi | null): void {
    const presence = installed !== this.installed;
    this.installed = installed;
    if (api !== this.api || !this.answered) {
      this.answered = true;
      this.subscription?.dispose();
      this.subscription = undefined;
      this.api = api;
      if (api) {
        try {
          this.subscription = api.onDidChangeHelmNotes(() => this.read(false));
        } catch (e) {
          this.say('warn', `regatta onDidChangeHelmNotes: ${message(e)}`);
        }
      }
      this.host.log('info', api ? 'regatta: found, apiVersion 1' : 'regatta: none');
    }
    this.read(presence);
  }

  // A peer's throw (a read while it deactivates) is no notes, never a broken view.
  private read(presence: boolean): void {
    let next = NONE;
    if (this.api) {
      try {
        next = copyNotes(this.api.helmNotes());
      } catch (e) {
        this.say('warn', `regatta helmNotes: ${message(e)}`);
      }
    }
    const changed = !sameNotes(next, this.current);
    this.current = next;
    if (changed || presence) this.onChange();
  }

  private say(level: 'info' | 'warn', line: string): void {
    if (this.said.has(line)) return;
    this.said.add(line);
    this.host.log(level, line);
  }
}

const KINDS: ReadonlySet<string> = new Set(['stall', 'waiting', 'skipper']);

/**
 * The peer's notes as a map of our own, each note checked and copied: a peer that changes its
 * map in place would otherwise compare equal to itself and never repaint a row, and a malformed
 * note is dropped rather than drawn.
 */
export function copyNotes(raw: unknown): ReadonlyMap<string, HelmNote> {
  const out = new Map<string, HelmNote>();
  if (!raw || typeof (raw as { [Symbol.iterator]?: unknown })[Symbol.iterator] !== 'function') return out;
  for (const entry of raw as Iterable<unknown>) {
    if (!Array.isArray(entry)) continue;
    const [id, n] = entry as [unknown, Partial<HelmNote> | null];
    if (typeof id !== 'string' || !n || typeof n !== 'object') continue;
    if (typeof n.kind !== 'string' || !KINDS.has(n.kind) || typeof n.word !== 'string' || typeof n.line !== 'string') continue;
    out.set(id, { kind: n.kind, word: n.word, line: n.line });
  }
  return out;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
