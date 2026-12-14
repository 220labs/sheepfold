import * as vscode from 'vscode';
import { readsJobNames, rowName } from './jobs';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { Connection, readFailure, triedLine } from './connection';
import {
  applyLiveness,
  newLivenessMemory,
  offersSshResume,
  claudeCanOpen,
  Classification,
  Group,
  PendingOpen,
  PENDING_MAX_AGE_MS,
  PENDING_TAKEN_HOLD_MS,
  parsePending,
  sameFolder,
  Nudge,
  Session,
  Seen,
  badgeTooltip,
  classify,
  claudeCodeUri,
  compileDispatchedPattern,
  clickHint,
  decidePending,
  excludeEmpty,
  expandHome,
  FALLBACK_BASE,
  fallbackSessionUrl,
  mirrorFromStatus,
  mirrorPageUrl,
  resolveOpenIn,
  searchFields,
  findRemote,
  firstLine,
  groupSessions,
  iconState,
  isActive,
  lastActive,
  isLocal,
  refreshDelaySeconds,
  MachineLabel,
  CliMissingError,
  WalkthroughStep,
  machineLabeler,
  missingProgram,
  walkthroughArgs,
  ModelStyle,
  machineName,
  mirrorSessionUrl,
  nudgeFor,
  nudgeText,
  parseSessions,
  countLine,
  resumeWithRetry,
  samePending,
  rememberStates,
  waitingOnly,
  tally,
  projectKey,
  resolveConfigDir,
  resolveModelStyle,
  sessionDescription,
  sessionLabel,
  worktreeName,
  sshFolderUri,
  tooltipFields,
} from './model';
import {
  ChildLinks,
  CodexEfforts,
  TranscriptIndex,
  childLinksDir,
  codexSessionsDir,
  readCliSettings,
  deletePending,
  deletePendingIf,
  dirExists,
  readLiveSessions,
  readPending,
  writePending,
  writePendingOverSsh,
} from './local';
import { effortGlyph, gait, markFile, modelFamily, restOpacity } from './marks';
import { EXTRA_SOURCES, KeptPage, NEEDS_MAX_MS, SourceFailure, cliEnv, plainArgs, readPages } from './pages';
import { HelmNote, LinkHost, REGATTA_ID, REGATTA_LISTED, RegattaLink } from './regattaLink';
import { Query, findMatch, isSearching, parseQuery, resultLine } from './search';
import { LinkServer, startLinkServer } from './linkServer';
import {
  DEFAULT_LINK_PORT,
  HANDLER_PATH,
  PING_NAME,
  findSession,
  handlerId,
  handlerUri,
  linkSource,
  matchRef,
  parseSessionRef,
  sessionFromTranscript,
  unlistedMessage,
} from './sessionLink';
import { RowParts, ViewHover, ViewIcon, ViewNode, WelcomeAction, buildNodes, welcomeFor } from './view';

const CLAUDE_OPEN_COMMAND = 'claude-vscode.editor.open';
// Its id as `vscode.extensions.getExtension` takes it (the manifest says `Anthropic`; ids
// compare without case).
const CLAUDE_EXTENSION_ID = 'anthropic.claude-code';

const KEY_SHOW_HOSTS = 'sheepfold.showHosts';
const KEY_SHOW_ALL = 'sheepfold.showAllInactive';
const NUDGE_SECONDS = 15;

function settings() {
  return vscode.workspace.getConfiguration('sheepfold');
}

// What the CLI's own config says (its machine name, its site); re-read at every refresh.
let cliMachine: string | null = null;
let siteOrigin: string = FALLBACK_BASE;

function readCli(): void {
  const c = readCliSettings(process.env, os.homedir());
  cliMachine = c.machine;
  siteOrigin = c.appOrigin ?? FALLBACK_BASE;
}

function localOptions() {
  return { hostname: os.hostname(), localMachines: settings().get<string[]>('localMachines', []) };
}

/** This host as the session list names it. */
function thisMachine(): string {
  return machineName(os.hostname(), cliMachine);
}

function claudeConfigDir(): string {
  return resolveConfigDir({
    setting: settings().get<string>('claudeConfigDir', ''),
    claudeCodeEnv: vscode.workspace.getConfiguration('claudeCode').get('environmentVariables'),
    processEnv: process.env.CLAUDE_CONFIG_DIR,
    home: os.homedir(),
  });
}

function workspacePaths(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
}

function runCli(cli: string, args: readonly string[] = plainArgs(), timeout = 20_000): Promise<string> {
  const program = expandHome(cli, os.homedir());
  // On Windows an npm-installed CLI is a .cmd shim, which Node runs only through a shell: one
  // command line, the program quoted (an args array beside `shell` is deprecated, DEP0190). The
  // arguments are fixed words, so the shell sees nothing a user typed but the quoted path.
  const win = process.platform === 'win32';
  const command = win ? [`"${program.replace(/"/g, '')}"`, ...args].join(' ') : program;
  return new Promise((resolve, reject) => {
    execFile(
      command,
      win ? [] : [...args],
      { timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true, shell: win, env: cliEnv(process.env) },
      (err, stdout, stderr) => {
        if (err) {
          // Through cmd.exe a missing program is not ENOENT but its own message.
          if (missingProgram(err as NodeJS.ErrnoException, String(stderr), win)) {
            reject(new CliMissingError(`spacesheep CLI not found (${cli}). Set sheepfold.cli to its full path.`));
          } else {
            // Whole, for `readFailure`: a timeout's stderr is empty and only `killed` says what happened.
            reject(Object.assign(new Error(firstLine(String(stderr)) || err.message), { exit: err.code, killed: err.killed }));
          }
          return;
        }
        resolve(String(stdout));
      },
    );
  });
}

/** What the page sends (media/view.js). */
type PageMessage =
  | { type: 'ready'; query: string }
  | { type: 'query'; text: string }
  | { type: 'open'; id: string }
  | { type: 'more'; scope: string }
  | { type: 'run'; action: WelcomeAction };

class SessionsProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private readonly visibility = new vscode.EventEmitter<boolean>();
  /** Fires when the view is shown or hidden. */
  readonly onDidChangeVisible = this.visibility.event;

  // Every row, whatever the search says: the badge and the nudges must not shrink with a filter.
  private groups: Group[] = [];
  private sessions: Session[] = [];
  private classes = new Map<string, Classification>();
  private readonly index = new TranscriptIndex(claudeConfigDir());
  private readonly codex = new CodexEfforts(codexSessionsDir(process.env, os.homedir()));
  private readonly links = new ChildLinks(childLinksDir(os.homedir()));
  private parents = new Map<string, string>();
  // The state each row showed when last seen, kept a day for rows that drop out of a refresh
  // (rememberStates); empty until the first good refresh, so the first load nudges nothing.
  private previous = new Map<string, Seen>();
  /** What changed at the last refresh, for the status-bar nudge. */
  nudge: Nudge | null = null;
  // Scopes whose cap the user lifted; in memory only.
  private readonly expanded = new Set<string>();
  // What regatta's helm says about rows (stalled, a skipper), by session id, from the Regatta
  // extension (src/regattaLink.ts); empty without it.
  private helmNotes: ReadonlyMap<string, HelmNote> = new Map();
  /** The Regatta extension is installed: its runs' names are read (src/jobs.ts). */
  private regatta = false;
  private now = Date.now();
  private query: Query = { kind: 'none' };
  /** The rows the bar leaves, by the field that matched; empty when it leaves them all. */
  private found: Group[] = [];
  private hits = new Map<string, string>();
  /** The list stops at the CLI's limit: more sessions exist than were searched. */
  private more = false;
  /** The extra sources (src/pages.ts) whose last read failed, with why. */
  private sourceFailures = new Map<string, string>();
  /** Each extra source's last good page, standing in while its own call fails. */
  private readonly sourcePages = new Map<string, KeptPage>();
  /** The CLI those pages came from: another one may be another account's. */
  private sourcesCli: string | null = null;
  /** The line over the list when nothing is searched for. */
  line: string | null = null;
  /** A run someone asked for is in flight: the indicator says Checking. */
  checking = false;
  /** When a run someone asked for last failed; null once one answers. */
  triedAt: number | null = null;
  /** What this window learnt from Claude Code's registry: who it saw live, who it saw end. */
  private readonly liveness = newLivenessMemory();
  private wantsSearchFocus = false;
  /** How the link to spacesheep is doing; a failed run lands here and leaves the rows alone. */
  readonly connection = new Connection();
  /** The last run failed because the CLI is not installed (and no run has worked since). */
  missing = false;
  loaded = false;
  private markLoaded: () => void = () => undefined;
  /** Settles when the first refresh is over, answered or not: a link that starts Sheepfold waits on it. */
  readonly firstLoad = new Promise<void>((resolve) => (this.markLoaded = resolve));
  private savedAt = 0;
  private restoreTried = false;

  constructor(
    private readonly state: vscode.Memento,
    private readonly extensionUri: vscode.Uri,
    private readonly run: (action: WelcomeAction) => void,
    /** The last good list, so a window opened offline still has rows to click. */
    private readonly lastList: string,
  ) {}

  get visible(): boolean {
    return this.view?.visible ?? false;
  }

  /** The view's description; the view exists only once it was first shown. */
  set description(text: string) {
    if (this.view) this.view.description = text;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = pageHtml(view.webview, media);
    view.description = thisMachine();
    view.webview.onDidReceiveMessage((m: PageMessage) => this.onMessage(m));
    view.onDidChangeVisibility(() => this.visibility.fire(view.visible));
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined;
    });
    this.visibility.fire(view.visible);
  }

  private onMessage(m: PageMessage): void {
    switch (m.type) {
      case 'ready':
        this.query = parseQuery(m.query);
        this.rebuild();
        if (this.wantsSearchFocus) this.focusSearch();
        return;
      case 'query':
        this.query = parseQuery(m.text);
        this.rebuild();
        return;
      case 'open': {
        const s = this.sessionById(m.id);
        const c = s && this.classOf(s);
        // A command surfaced its own failure; a message handler must, or it is an unhandled rejection.
        if (s && c)
          openSession(s, c).catch((e: unknown) =>
            void vscode.window.showErrorMessage(`Sheepfold could not open the session: ${e instanceof Error ? e.message : String(e)}`),
          );
        return;
      }
      case 'more':
        this.toggleMore(m.scope);
        return;
      case 'run':
        this.run(m.action);
        return;
    }
  }

  focusSearch(): void {
    this.wantsSearchFocus = !this.view;
    void this.view?.webview.postMessage({ type: 'focusSearch' });
  }

  get showHosts(): boolean {
    return this.state.get<boolean>(KEY_SHOW_HOSTS, false);
  }

  get showAllInactive(): boolean {
    return this.state.get<boolean>(KEY_SHOW_ALL, false);
  }

  async toggleHosts(): Promise<void> {
    await this.state.update(KEY_SHOW_HOSTS, !this.showHosts);
    this.post();
  }

  async setShowAllInactive(on: boolean): Promise<void> {
    await this.state.update(KEY_SHOW_ALL, on);
    this.rebuild();
  }

  /** The link calls this only when the notes or Regatta's presence changed, so every call repaints. */
  setHelmNotes(notes: ReadonlyMap<string, HelmNote>, regatta: boolean): void {
    this.helmNotes = notes;
    this.regatta = regatta;
    this.rebuild();
  }

  toggleMore(scope: string): void {
    if (!this.expanded.delete(scope)) this.expanded.add(scope);
    this.rebuild();
  }

  // Machine labels over every machine in the list (and this one), kept until the list or the
  // setting changes.
  private labels: { sessions: Session[]; key: string; label: MachineLabel } | null = null;

  private labeler(): MachineLabel {
    const overrides = settings().get<unknown>('machineLabels');
    const key = JSON.stringify(overrides ?? null) + '|' + thisMachine();
    if (!this.labels || this.labels.sessions !== this.sessions || this.labels.key !== key) {
      this.labels = {
        sessions: this.sessions,
        key,
        label: machineLabeler([thisMachine(), ...this.sessions.map((s) => s.machine)], overrides),
      };
    }
    return this.labels.label;
  }

  /** Regroup the rows already fetched (cap, toggle and search changes need no CLI run). */
  rebuild(post = true): void {
    const options = {
      now: this.now,
      expanded: this.expanded,
      isDispatched: (s: Session) => this.classes.get(s.sessionId)?.dispatched ?? false,
      // The CLI's parent_id works across machines; a local link file covers a CLI without it.
      parentOf: (s: Session) => s.parentId ?? this.parents.get(s.sessionId) ?? null,
      groupByBranch: settings().get<boolean>('groupByBranch', true),
      jobNames: readsJobNames(settings().get<unknown>('jobNames'), this.regatta),
    };
    this.groups = groupSessions(this.sessions, {
      ...options,
      hideDoneAfterHours: settings().get<number>('hideDoneAfterHours', 24),
      exclude: excludeEmpty(this.classes, settings().get<boolean>('showEmpty', false)),
      inactivePerGroup: settings().get<number>('inactivePerGroup', 3),
      showAllInactive: this.showAllInactive,
    });
    this.hits = new Map();
    if (isSearching(this.query)) {
      for (const s of this.sessions) {
        const field = findMatch(this.query, this.fieldsOf(s));
        if (field) this.hits.set(s.sessionId, field);
      }
      // A search reaches every row fetched: the old, the capped and the empty ones too.
      this.found = groupSessions(this.sessions, {
        ...options,
        hideDoneAfterHours: 0,
        exclude: (s) => !this.hits.has(s.sessionId),
        showAllInactive: true,
      });
    }
    if (post) this.post();
  }

  /** `searchFields`, and helm's note when there is one. */
  private fieldsOf(s: Session): Array<readonly [string, string]> {
    const note = this.helmNotes.get(s.sessionId);
    return [...searchFields(s, this.label(s), thisMachine(), this.now), ...(note ? ([['Helm', `${note.word} ${note.line}`]] as const) : [])];
  }

  /**
   * Send the page what it should show. Nothing listens until the view was first shown. `smooth`
   * is for a refresh, the one change nobody asked for: what the user does lands at once.
   */
  post(smooth = false): void {
    const view = this.view;
    if (!view) return;
    const searching = isSearching(this.query);
    // 'empty' counts the unfiltered list; a search reaches the rows it hides, so its hits still show.
    const quiet =
      this.status === 'ok' || this.status === 'loading' || (searching && this.sessions.length > 0) || (searching && this.status === 'empty');
    const welcome = quiet ? null : welcomeFor(this.status, this.connection.failure);
    const nodes: ViewNode[] = welcome
      ? []
      : buildNodes(searching ? this.found : this.groups, {
          row: (s, g, kids) => this.row(s, g.key, kids, view.webview),
          matched: searching ? this.hits : undefined,
        });
    void view.webview.postMessage({
      type: 'state',
      nodes,
      searching,
      bad: this.query.kind === 'bad',
      // The error screen says it all; nothing goes over it.
      line: welcome && this.status === 'error' ? null : (resultLine(this.query, this.hits.size, this.sessions.length, this.more) ?? this.line),
      welcome,
      smooth,
      link: this.missing ? 'unknown' : this.checking ? 'checking' : this.connection.link,
      linkTitle: this.missing ? '' : this.checking ? 'Refreshing…' : this.connection.title,
      stale: this.connection.stale,
      hoverDelay: vscode.workspace.getConfiguration('workbench').get<number>('hover.delay'),
    });
  }

  async refresh(): Promise<void> {
    try {
      const cli = settings().get<string>('cli', 'spacesheep');
      // The plain page and one short page per non-Claude harness, at once (src/pages.ts).
      if (cli !== this.sourcesCli) {
        this.sourcePages.clear();
        this.sourcesCli = cli;
      }
      const { text: out, failures } = await readPages((args, timeout) => runCli(cli, args, timeout), this.sourcePages);
      this.noteSourceFailures(failures);
      this.apply(parseSessions(out));
      this.connection.succeeded(Date.now());
      this.missing = false;
      this.save(out);
    } catch (e) {
      this.nudge = null;
      if (e instanceof CliMissingError) {
        // Nothing will ever refresh these rows, and the page must say how to fix that. Not a
        // failure of the link: there is no link to speak of.
        this.sessions = [];
        this.classes = new Map();
        this.sourcePages.clear();
        this.missing = true;
      } else {
        this.missing = false;
        this.noteFailure(e);
        // Signed out: whoever signs in next may be someone else, whose list must not hold these.
        if (this.connection.failure?.kind === 'auth') this.sourcePages.clear();
        // Only a window no run has answered: an answer, even an empty one, is newer than the copy.
        // Never signed out: the copy may be another account's.
        if (!this.connection.everConnected && !this.restoreTried && this.connection.failure?.kind !== 'auth') this.restore();
      }
    }
    this.loaded = true;
    this.markLoaded();
    // Not posted here: the caller sets the line from this run first, then posts once.
    this.rebuild(false);
  }

  /** An extra source that failed, logged when what it means changes rather than on every poll. */
  private noteSourceFailures(failures: readonly SourceFailure[]): void {
    const now = new Map(
      failures.map((f) => [f.source, `not read (${f.message}); ${f.kept ? 'its last rows stay a few minutes' : 'its rows beyond the main list are out until it answers'}`]),
    );
    for (const [source, line] of now) if (this.sourceFailures.get(source) !== line) log?.warn(`source ${source}: ${line}`);
    for (const source of this.sourceFailures.keys()) if (!now.has(source)) log?.info(`source ${source}: read again`);
    this.sourceFailures = now;
  }

  /** A failed run changes what the link says and nothing else: the rows stay as they were. */
  private noteFailure(e: unknown): void {
    const { message, exit, killed } = e as Error & { exit?: number | string | null; killed?: boolean };
    const was = this.connection.link;
    this.connection.failed(readFailure(message ?? String(e), exit, killed), Date.now());
    if (this.connection.link !== was) log?.warn(`link: ${this.connection.link} (${this.connection.failure?.reason})`);
  }

  private apply(parsed: ReturnType<typeof parseSessions>): void {
    this.now = parsed.now ?? Date.now();
    this.more = parsed.more;
    this.index.setConfigDir(claudeConfigDir());
    readCli();
    const { hostname, localMachines } = localOptions();
    const home = os.homedir();
    const folders = workspacePaths();
    const dispatchedPattern = compileDispatchedPattern(settings().get<string>('dispatchedTitlePattern', ''));
    // This machine's processes over what spacesheep last heard: a session whose process is gone
    // ended, and one spacesheep thinks went silent mid-turn takes Claude Code's own status.
    parsed = {
      ...parsed,
      sessions: applyLiveness(
        parsed.sessions,
        readLiveSessions([...new Set([expandHome(claudeConfigDir(), home), path.join(home, '.claude')])]),
        // Only a row that names this machine: a row with no machine may be anyone's.
        (s) => s.machine !== null && isLocal(s.machine, hostname, localMachines, cliMachine),
        this.now,
        this.liveness,
      ),
    };
    this.sessions = parsed.sessions;
    this.parents = this.links.read();
    // `previous` outlives a failure, so what changed across one still nudges; a copy's states are old.
    this.nudge = this.loaded && !this.connection.fromCopy ? nudgeFor(this.previous, parsed.sessions) : null;
    // Rows missing from this refresh are remembered as long as a page may bring them back
    // (rememberStates): the needs-you page reaches back NEEDS_MAX_MS, and a row it returns after a
    // miss must not nudge again as new.
    this.previous = rememberStates(this.previous, parsed.sessions, this.now - NEEDS_MAX_MS);
    this.classes = new Map();
    for (const s of parsed.sessions) {
      const here = isLocal(s.machine, hostname, localMachines, cliMachine);
      // Effort: the CLI's, the model id's, else the newest turn of a transcript on this
      // machine (Claude Code's or Codex's); a remote session's stays unknown.
      if (!s.effort && here) {
        s.effort =
          s.source === 'codex'
            ? this.codex.effort(s.sessionId, s.startedAt)
            : this.index.effort(s.sessionId, s.cwd ? expandHome(s.cwd, home) : null);
      }
      this.classes.set(s.sessionId, this.classifyRow(s, here, folders, dispatchedPattern));
    }
  }

  private classifyRow(s: Session, local: boolean, folders: readonly string[], dispatchedPattern: RegExp | null): Classification {
    return classify(s, {
      local,
      folders,
      home: os.homedir(),
      transcript: (id, cwd) => this.index.info(id, cwd),
      dirExists,
      dispatchedPattern,
    });
  }

  /** A row the list lacks (a link to an older session) judged as `apply` judges the list's. */
  classifyExtra(s: Session): Classification {
    const { hostname, localMachines } = localOptions();
    return this.classifyRow(
      s,
      isLocal(s.machine, hostname, localMachines, cliMachine),
      workspacePaths(),
      compileDispatchedPattern(settings().get<string>('dispatchedTitlePattern', '')),
    );
  }

  /** Keep the CLI's answer for `restore`, once a minute at most; a lost copy costs nothing. */
  private save(out: string): void {
    const now = Date.now();
    if (now - this.savedAt < 60_000) return;
    this.savedAt = now;
    // Every window writes it: a rename means none reads half of another's.
    const temp = `${this.lastList}.${process.pid}`;
    void fs.promises
      .mkdir(path.dirname(this.lastList), { recursive: true })
      .then(() => fs.promises.writeFile(temp, out, { mode: 0o600 }))
      .then(() => fs.promises.rename(temp, this.lastList))
      .catch((e: unknown) => log?.info(`last list not saved: ${e instanceof Error ? e.message : String(e)}`));
  }

  /** A window opened with no link: the last good list, dated as such, beats an error screen. */
  private restore(): void {
    this.restoreTried = true;
    try {
      const parsed = parseSessions(fs.readFileSync(this.lastList, 'utf8'));
      this.apply(parsed);
      this.nudge = null;
      // A copy's states are old: trusted only to say a row was already waiting, so a row the
      // first live run lacks cannot later "finish" from a state hours old (rememberStates).
      this.previous = waitingOnly(this.previous);
      this.connection.restored(parsed.now ?? fs.statSync(this.lastList).mtimeMs);
    } catch {
      // None yet, or unreadable: the error screen is the honest answer.
    }
  }

  sessionById(id: string): Session | undefined {
    return this.sessions.find((s) => s.sessionId === id);
  }

  get allSessions(): readonly Session[] {
    return this.sessions;
  }

  /**
   * This machine's transcript of a session, whether or not the list has it. The listing is read
   * afresh: a session started since the last refresh (one naming itself in a link) is in no
   * listing yet, and a refresh that keeps failing never renews it.
   */
  transcript(id: string) {
    this.index.relist();
    return this.index.info(id);
  }

  classOf(s: Session): Classification | undefined {
    return this.classes.get(s.sessionId);
  }

  get groupList(): readonly Group[] {
    return this.groups;
  }

  label(s: Session): string {
    return sessionLabel(s, this.classes.get(s.sessionId)?.firstUser);
  }

  get status(): 'loading' | 'missing' | 'error' | 'empty' | 'ok' {
    if (!this.loaded) return 'loading';
    if (this.missing) return 'missing';
    // No rows and no answer: "empty" would be a claim about sessions nobody could ask about.
    if (this.groups.length === 0 && this.connection.noticed) return 'error';
    // A blip at startup stays blank rather than flash the error screen.
    if (this.sessions.length === 0 && this.connection.failing && !this.connection.everConnected) return 'loading';
    return this.groups.length === 0 ? 'empty' : 'ok';
  }

  /** A session's row: what used to be its TreeItem. */
  private row(s: Session, project: string, kids: readonly Session[], webview: vscode.Webview): RowParts {
    const c = this.classOf(s);
    const { hostname, localMachines } = localOptions();
    const local = isLocal(s.machine, hostname, localMachines, cliMachine);
    const note = this.helmNotes.get(s.sessionId);
    const style = modelStyle();
    const label = sessionLabel(s, c?.firstUser);
    const named = readsJobNames(settings().get<unknown>('jobNames'), this.regatta)
      ? rowName(s, label, project, label === worktreeName(s.cwd))
      : { label };
    const card = hoverFor(s, c, thisMachine(), this.now, kids.length, note);
    // The emoji's words, for a sighted user too: the card's first field.
    const hover = 'verb' in named ? { ...card, fields: [['Kind', named.verb.words] as const, ...card.fields] } : card;
    return {
      ...named,
      glyph: (style === 'glyph' && effortGlyph(s.model, s.effort)) || undefined,
      rest: restOpacity(iconState(s)),
      description: [
        sessionDescription(
          s,
          this.now,
          local,
          c,
          this.showHosts ? (s.machine ? machineName(s.machine) : thisMachine()) : null,
          style,
          this.labeler(),
          // A row at rest says when its work was last active, which is what it is sorted by.
          isActive(s) ? s.lastAt : lastActive(s, kids),
        ),
        kids.length ? `+${kids.length}` : null,
        note?.word,
      ]
        .filter(Boolean)
        .join(' · '),
      icon: viewIcon(s, webview),
      // A saved list's "working" may be days old: the mark says so by holding still.
      gait: iconState(s) === 'working' && !s.quiet && !this.connection.fromCopy ? gait(s.sessionId) : undefined,
      hover,
      context: {
        webviewSection: 'session',
        sessionId: s.sessionId,
        local,
        hasUrl: Boolean(s.url),
        nonEmpty: Boolean(c && c.kind !== 'empty'),
      },
    };
  }
}

/** The page: every style and script is a file of ours, so the policy needs no inline anything. */
function pageHtml(webview: vscode.Webview, media: vscode.Uri): string {
  const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'view.css'));
  const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'view.js'));
  const src = webview.cspSource;
  // In the page rather than an <img>, so it takes the theme's ink, and rather than a CSS mask, which
  // loads with CORS from an origin that is not the page's.
  const logo = fs.readFileSync(vscode.Uri.joinPath(media, 'sheepfold.svg').fsPath, 'utf8');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${src}; style-src ${src}; script-src ${src};">
<link rel="stylesheet" href="${css}"></head>
<body>
<div class="bar"><input id="search" class="search" type="text" spellcheck="false" placeholder="Search sessions, or /pattern/" title="Search every field of a session: title, id, branch, folder, model, machine…"></div>
<div class="status"><button id="link" class="link unknown" type="button"><svg class="bars" viewBox="0 0 13 11" width="13" height="11"><rect x="0" y="7" width="3" height="4" rx=".6"/><rect x="5" y="4" width="3" height="7" rx=".6"/><rect x="10" y="0" width="3" height="11" rx=".6"/><line class="cut" x1="0.5" y1="10.5" x2="12.5" y2="0.5"/></svg></button><span id="line" class="line"></span></div>
<div class="listbox"><div id="list" class="list" role="tree" data-vscode-context='{"preventDefaultContextMenuItems":true}'></div><div id="ghosts" class="ghosts"></div></div>
<div id="hover" class="hover" role="tooltip" hidden></div>
<template id="logo">${logo}</template>
<script src="${js}"></script>
</body></html>`;
}

// media/marks in the installed extension; set at activation.
let marksDir: vscode.Uri | undefined;

/** The row's model mark in its state's look (src/marks.ts), one file per theme kind. */
function iconFor(s: Session): vscode.TreeItem['iconPath'] {
  const family = modelFamily(s.model, s.source);
  // A quiet working row holds still, as in the view (its gait): it may have died.
  const look = s.quiet ? 'still' : iconState(s);
  if (!marksDir) return new vscode.ThemeIcon('circle-outline');
  return {
    light: vscode.Uri.joinPath(marksDir, markFile(family, look, 'light')),
    dark: vscode.Uri.joinPath(marksDir, markFile(family, look, 'dark')),
  };
}

/** The same mark as the page can load it. */
function viewIcon(s: Session, webview: vscode.Webview): ViewIcon | null {
  if (!marksDir) return null;
  const family = modelFamily(s.model, s.source);
  // A working mark's motion is the page's (media/view.css), each row to its own gait.
  const state = iconState(s);
  const look = state === 'working' ? 'still' : state;
  const uri = (theme: 'light' | 'dark') => webview.asWebviewUri(vscode.Uri.joinPath(marksDir!, markFile(family, look, theme))).toString();
  return { light: uri('light'), dark: uri('dark') };
}

/** `sheepfold.modelStyle`; the old `showModel: false` still means `none` if modelStyle is unset. */
function modelStyle(): ModelStyle {
  const cfg = settings();
  const set = cfg.inspect<string>('modelStyle');
  return resolveModelStyle(
    { explicit: set?.workspaceFolderValue ?? set?.workspaceValue ?? set?.globalValue, effective: cfg.get<string>('modelStyle', 'glyph') },
    cfg.get<boolean>('showModel'),
  );
}

/** The Get started walkthrough at a tool's step: how to add a tool that is not installed. */
function openWalkthrough(step: WalkthroughStep): Thenable<unknown> {
  return vscode.commands.executeCommand('workbench.action.openWalkthrough', walkthroughArgs(step));
}

function remoteFor(s: Session) {
  return findRemote(settings().get<unknown>('remotes'), s.machine);
}

function hoverFor(s: Session, c: Classification | undefined, here: string, now: number, started = 0, note?: HelmNote): ViewHover {
  const lines: string[] = [];
  if (started > 0) lines.push(`${started === 1 ? '1 more session' : `${started} more sessions`} below: started by this one, or on the same branch.`);
  if (note) lines.push(note.line);
  if (c) lines.push(clickHint(c, s, remoteFor(s) !== null, resumeEnabled()));
  const title = sessionLabel(s, c?.firstUser);
  // The card's heading is the title already; a `Title` line only earns its place when it differs.
  const fields = tooltipFields(s, here, now).filter(([label, value]) => label !== 'Title' || value !== title);
  return { title, fields, lines };
}

let noMirrorNoticeShown = false;
// What a click decided and why: the Output panel's "Sheepfold" channel, also a file in VS Code's
// logs, so a click that went to the browser can be explained without a debugger.
let log: vscode.LogOutputChannel | undefined;

/**
 * Where the spacesheep mirror runs: `sheepfold.mirrorUrl` when set, else what the CLI says
 * (`spacesheep mirror status --json`, CLI 1.27+). Null when none runs, or the CLI has no mirror
 * yet. Asking the CLI rather than probing a port: anything can answer on a port.
 */
// The last answer, kept two minutes: asking the CLI costs a process start (about 1.3 s seen from
// VS Code), and a click should not wait for it every time. Warmed at activation.
let mirrorCache: { base: string | null; at: number } | null = null;
const MIRROR_TTL_MS = 120_000;

async function mirrorBase(): Promise<string | null> {
  const set = settings().get<string>('mirrorUrl', '').trim();
  if (set) {
    log?.info(`mirror: sheepfold.mirrorUrl ${set}`);
    return set;
  }
  // "None" is kept only 15 s, so a mirror just turned on is seen at the next click or so.
  if (mirrorCache && Date.now() - mirrorCache.at < (mirrorCache.base ? MIRROR_TTL_MS : 15_000)) return mirrorCache.base;
  const base = await askMirror();
  mirrorCache = { base, at: Date.now() };
  return base;
}

async function askMirror(): Promise<string | null> {
  let out: string;
  try {
    out = await runCli(settings().get<string>('cli', 'spacesheep'), ['mirror', 'status', '--json'], 5_000);
  } catch (e) {
    log?.info(`mirror: none (\`spacesheep mirror status\` failed: ${e instanceof Error ? e.message : String(e)})`);
    return null;
  }
  const base = mirrorFromStatus(out, siteOrigin);
  log?.info(base ? `mirror: ${base}` : `mirror: none for ${siteOrigin} (status said ${out.replace(/\s+/g, ' ').trim().slice(0, 200)})`);
  return base;
}

/** `sheepfold.openIn`; the old `remoteOpenIn: external` still means the browser if openIn is unset. */
function openIn(): 'editor' | 'browser' {
  const cfg = settings();
  const set = cfg.inspect<string>('openIn');
  return resolveOpenIn(
    { explicit: set?.workspaceFolderValue ?? set?.workspaceValue ?? set?.globalValue, effective: cfg.get<string>('openIn', 'editor') },
    cfg.get<string>('remoteOpenIn'),
  );
}

/**
 * A session's spacesheep page: in a VS Code tab through the mirror (spacesheep.dev refuses to
 * be framed; the mirror serves it framable, signed in with the CLI's key), else the browser.
 */
async function showOnSpacesheep(s: Session): Promise<void> {
  const opts = pageOptions();
  if (openIn() === 'editor') {
    const base = await mirrorBase();
    if (base) {
      try {
        const origin = await forwardedMirror(base);
        if (origin) {
          const url = mirrorSessionUrl(s, { ...opts, mirrorUrl: origin });
          log?.info(`open ${s.sessionId} in a tab: ${url}`);
          await vscode.commands.executeCommand('simpleBrowser.show', url);
          const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
          if (tab) tabSessions.set(tab, s);
          updateTabContext();
          return;
        }
      } catch (e) {
        // no Simple Browser (some VS Code builds): the browser below
        log?.warn(`tab failed, opening the browser: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else if (!noMirrorNoticeShown) {
      noMirrorNoticeShown = true;
      void vscode.window.showInformationMessage(
        'spacesheep pages open in a VS Code tab while `spacesheep mirror on` runs (spacesheep CLI 1.27 or later). Until then, in your browser.',
      );
    }
  }
  await openInBrowser(s, `openIn: ${openIn()}`);
}

/**
 * The mirror's origin as this window reaches it. In a Remote-SSH window the mirror runs on the
 * remote host: only the base is forwarded, and the caller appends the path as built (a Uri round
 * trip would decode its escapes, `%2F` → `/`). The mirror rewrites every link to its own port and
 * refuses writes from another, so a forward that lands on a different local port would half-work:
 * null then, and the browser instead.
 */
async function forwardedMirror(base: string): Promise<string | null> {
  const forwarded = await vscode.env.asExternalUri(vscode.Uri.parse(base));
  const origin = new URL(forwarded.toString(true)).origin;
  if (new URL(origin).port !== new URL(base).port) {
    log?.warn(`mirror forwarded to ${origin}, not its own port ${new URL(base).port}: the browser instead`);
    return null;
  }
  return origin;
}

/**
 * Any page Regatta's board opens through SheepfoldApi.openPage: a spacesheep page (a doc's course
 * page) in the mirror's tab as a session page opens, any other page (GitHub) in the browser, which
 * it would refuse to be framed.
 */
async function openPage(url: string): Promise<void> {
  if (openIn() === 'editor' && mirrorPageUrl(url, 'http://localhost', siteOrigin)) {
    const base = await mirrorBase();
    try {
      const origin = base ? await forwardedMirror(base) : null;
      const page = origin ? mirrorPageUrl(url, origin, siteOrigin) : null;
      if (page) {
        log?.info(`open a page in a tab: ${page}`);
        await vscode.commands.executeCommand('simpleBrowser.show', page);
        return;
      }
    } catch (e) {
      log?.warn(`tab failed, opening the browser: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  log?.info(`open a page in the browser: ${url}`);
  await vscode.env.openExternal(vscode.Uri.parse(url));
}

function pageOptions() {
  return {
    mirrorUrl: '',
    remoteSessionPath: settings().get<string>('remoteSessionPath', '/sessions/{source}/{id}'),
    siteOrigin,
  };
}

/**
 * Which session Sheepfold showed in which tab. `simpleBrowser.show` opens VS Code's integrated
 * browser where there is one (1.142: a new tab per call), else Simple Browser's one reused
 * panel. Neither tells an extension the URL a tab shows, so the tab active right after the open
 * is remembered; VS Code keeps one Tab object per tab for its life. A link followed inside the
 * tab, or Simple Browser's panel reused for another page, is not seen; a tab restored by a
 * reload is not known until its row is clicked again.
 */
const tabSessions = new WeakMap<vscode.Tab, Session>();

function sessionInActiveTab(): Session | undefined {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  return tab && tabSessions.get(tab);
}

/** `sheepfold.tabSession`: the active tab holds a session page Sheepfold opened. */
function updateTabContext(): void {
  void vscode.commands.executeCommand('setContext', 'sheepfold.tabSession', !!sessionInActiveTab());
}

/**
 * A session's page on the spacesheep site itself, in the browser, whatever `openIn` says. The
 * Session tab signs a message with a passkey for the site's own domain, which a page served
 * from the mirror (`localhost`) can never use: from a tab, the page reads but cannot send
 * (`docs/talk-from-tab-2026-10-16.md`).
 */
async function openInBrowser(s: Session, why = 'asked'): Promise<void> {
  const url = fallbackSessionUrl(s, pageOptions());
  log?.info(`open ${s.sessionId} in the browser (${why}): ${url}`);
  await vscode.env.openExternal(vscode.Uri.parse(url));
}

async function resumeInClaudeCode(sessionId: string): Promise<void> {
  const registered = (await vscode.commands.getCommands(true)).includes(CLAUDE_OPEN_COMMAND);
  if (registered) {
    try {
      await vscode.commands.executeCommand(CLAUDE_OPEN_COMMAND, sessionId);
      return;
    } catch {
      // fall through to the URI handler
    }
  }
  await vscode.env.openExternal(vscode.Uri.parse(claudeCodeUri(vscode.env.uriScheme, sessionId)));
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Resume a handed-over session in this window: activate Claude Code, then run its open command,
 * retrying while it starts (`resumeWithRetry`). Polling for the command alone never started the
 * extension, and its own activation (`onStartupFinished` in its 2.1 manifest) can come after a
 * new window's first seconds. An activation that never settles is waited on 10 s at most. The
 * pending file goes only once the command ran; on failure it stays until it expires, so a reload
 * of this window within the two minutes tries again, and the failure is said, not swallowed.
 */
async function runPending(p: PendingOpen): Promise<void> {
  log?.info(`pending open: resuming ${p.sessionId} in ${p.folder}`);
  // Marked as taken, so a second window with the same folder leaves it to this one.
  if (samePending(readPending(os.homedir()), p)) writePending(os.homedir(), { ...p, takenAt: Date.now() });
  const ok = await resumeWithRetry({
    activate: () => Promise.race([Promise.resolve(vscode.extensions.getExtension(CLAUDE_EXTENSION_ID)?.activate()), sleep(10_000)]),
    registered: async () => (await vscode.commands.getCommands(true)).includes(CLAUDE_OPEN_COMMAND),
    run: () => Promise.resolve(vscode.commands.executeCommand(CLAUDE_OPEN_COMMAND, p.sessionId)),
    sleep,
  });
  if (ok) {
    deletePendingIf(os.homedir(), p);
    return;
  }
  // Untaken again, so a reload of this window (or another) can try within the two minutes.
  if (samePending(readPending(os.homedir()), p)) writePending(os.homedir(), { sessionId: p.sessionId, folder: p.folder, at: p.at });
  const installed = vscode.extensions.getExtension(CLAUDE_EXTENSION_ID) !== undefined;
  log?.warn(`pending open: ${p.sessionId} not resumed (Claude Code ${installed ? 'never ran its open command' : 'not found'})`);
  const pick = await vscode.window.showWarningMessage(
    installed
      ? `Claude Code did not start in this window, so session ${p.sessionId.slice(0, 8)} was not resumed.`
      : `Claude Code is not installed or not enabled in this window, so session ${p.sessionId.slice(0, 8)} was not resumed.`,
    'Try again',
  );
  if (pick) await runPending(p);
}

/** Off by default: until the owner turns it on, a click only navigates (Claude Code for a
 * session in this workspace, spacesheep for every other) and never opens windows or writes
 * anything to another host. */
function resumeEnabled(): boolean {
  return vscode.workspace.getConfiguration('sheepfold').get<boolean>('resume', false);
}

// Pending opens this window has started, by session and moment: each is tried once on its own
// (activation or a focus), and "Try again" is the way to repeat it.
const tried = new Set<string>();

/**
 * Runs at activation, before and independent of the first CLI refresh: on a host where the CLI
 * is missing or signed out, resuming still works. `decidePending` reads nothing but the stored
 * value and this window's folders. The value is a file in this host's home, not globalState:
 * that is per profile, and a new window can open in another profile. Runs again whenever this
 * window gains focus: `vscode.openFolder` on a folder already open in another window focuses
 * that window rather than opening one, and nothing activates there.
 */
function resumePending(): void {
  if (!resumeEnabled()) return;
  const home = os.homedir();
  const folders = (vscode.workspace.workspaceFolders ?? []).flatMap((f) => [f.uri.fsPath, f.uri.path]);
  const decision = decidePending(readPending(home), Date.now(), folders);
  if (decision.run) {
    const key = `${decision.run.sessionId}@${decision.run.at}`;
    if (tried.has(key)) return;
    tried.add(key);
    void runPending(decision.run);
  } else if (decision.clear) {
    deletePending(home);
  }
}

/** Whether `target` is one of this window's folders (no new window would open for it). */
function openHere(target: vscode.Uri): boolean {
  // VS Code finds a folder's window ignoring path case except for local files on Linux.
  const ignoreCase = target.scheme !== 'file' || process.platform !== 'linux';
  return (vscode.workspace.workspaceFolders ?? []).some((f) => sameFolder(f.uri, target, ignoreCase));
}

/**
 * Hand the session to the window that is about to open: write the pending file on the host
 * where that window's extension will run (here, or over ssh), then open the folder. If the
 * hand-over fails, say why and offer spacesheep instead of opening a window that cannot resume.
 * The window that takes it may be a new one (it activates) or one that already had the folder
 * open (VS Code focuses it; `resumePending` runs on focus). A folder this window has open needs
 * no hand-over. Whichever window it is, if none took a local hand-over by the time it expires,
 * this window removes it and says so (a remote one expires unseen: reading it costs an ssh).
 */
async function openFolderAndResume(
  s: Session,
  target: vscode.Uri,
  folder: string,
  sshHost: string | null,
): Promise<void> {
  if (openHere(target)) {
    log?.info(`open ${s.sessionId} in a new window: ${folder} is open here, resuming here`);
    await resumeInClaudeCode(s.sessionId);
    return;
  }
  const pending: PendingOpen = { sessionId: s.sessionId, folder, at: Date.now() };
  try {
    if (sshHost) await writePendingOverSsh(sshHost, pending);
    else writePending(os.homedir(), pending);
  } catch (e) {
    const reason = firstLine(e instanceof Error ? e.message : String(e));
    const where = sshHost ? `on ${sshHost} over ssh (a key is needed; ssh runs in batch mode)` : 'in ~/.sheepfold';
    const pick = await vscode.window.showWarningMessage(`Could not hand the session over ${where}: ${reason}`, ...pageOffer(s));
    if (pick) await showOnSpacesheep(s);
    return;
  }
  try {
    await vscode.commands.executeCommand('vscode.openFolder', target, { forceNewWindow: true });
  } catch (e) {
    if (!sshHost) deletePendingIf(os.homedir(), pending);
    throw e;
  }
  if (!sshHost) watchPending(s, pending);
}

// Cleared when the extension stops, so no expiry check outlives it.
const pendingWatches = new Set<NodeJS.Timeout>();

// Rows a link built from a transcript alone (`sessionFromTranscript`): spacesheep has no page
// for them, so nothing offers one.
const unlistedRows = new WeakSet<Session>();

function pageOffer(s: Session): string[] {
  return unlistedRows.has(s) ? [] : ['Show on spacesheep'];
}

/**
 * When a local hand-over expires still in place, no window took it (Sheepfold not running
 * there, `sheepfold.resume` off there, or Claude Code failed and that window said so):
 * remove it and offer spacesheep here. Timed from the click, so it looks before the grace in
 * which no other window clears an expired value; a window that took it lately and is still on
 * it (`takenAt` within the hold) is waited for, once more, rather than told over.
 */
function watchPending(s: Session, p: PendingOpen, at = p.at + PENDING_MAX_AGE_MS + 1000): void {
  const timer = setTimeout(() => {
    pendingWatches.delete(timer);
    const q = parsePending(readPending(os.homedir()));
    const now = Date.now();
    if (q && samePending(q, p) && q.takenAt !== undefined && now - q.takenAt >= 0 && now - q.takenAt < PENDING_TAKEN_HOLD_MS) {
      watchPending(s, p, q.takenAt + PENDING_TAKEN_HOLD_MS + 1000);
      return;
    }
    if (!deletePendingIf(os.homedir(), p)) return; // taken and done, or replaced by a newer click
    log?.warn(`pending open: ${p.sessionId} for ${p.folder} expired untaken`);
    void vscode.window
      .showWarningMessage(
        `No window resumed "${sessionLabel(s)}" (${p.folder}) within two minutes. The window for that folder needs Sheepfold with sheepfold.resume on, and Claude Code.`,
        ...pageOffer(s),
      )
      .then((pick) => (pick ? showOnSpacesheep(s) : undefined));
  }, Math.max(0, at - Date.now()));
  pendingWatches.add(timer);
}

type Choice = vscode.QuickPickItem & { action: 'window' | 'spacesheep' };

/** "Open in new window" for a row: a local folder, or the SSH folder on the row's machine. */
async function openInNewWindow(s: Session, c: Classification): Promise<void> {
  if (!resumeEnabled()) return;
  if (c.kind === 'remote') {
    // Claude Code over SSH would open a Codex or Antigravity id blank, as openSession says.
    if (!offersSshResume(c) || !claudeCanOpen(s)) return showOnSpacesheep(s);
    const host = remoteFor(s);
    if (!host) {
      void vscode.window.showInformationMessage(
        `Set sheepfold.remotes for ${s.machine ?? 'this machine'} (sshHost and home) to open it over SSH.`,
      );
      return;
    }
    const parts = sshFolderUri(host, s.cwd);
    await openFolderAndResume(s, vscode.Uri.from(parts), parts.path, host.sshHost);
    return;
  }
  if (c.kind === 'here' || c.kind === 'otherFolder') {
    const folder = c.folder ?? (s.cwd ? expandHome(s.cwd, os.homedir()) : null);
    if (!folder) {
      void vscode.window.showInformationMessage('This session has no folder to open.');
      return;
    }
    await openFolderAndResume(s, vscode.Uri.file(folder), vscode.Uri.file(folder).fsPath, null);
    return;
  }
  if (c.kind === 'noTranscript' || c.kind === 'sdk' || c.kind === 'otherAgent') await openSession(s, c);
  else void vscode.window.showInformationMessage('This session never got a prompt — nothing to open.');
}

async function openSession(s: Session, c: Classification): Promise<void> {
  log?.info(`click ${s.sessionId} (${s.machine ?? 'no machine'}): ${c.kind}`);
  switch (c.kind) {
    case 'here':
      await resumeInClaudeCode(s.sessionId);
      return;
    case 'otherFolder': {
      if (!resumeEnabled()) {
        await showOnSpacesheep(s);
        return;
      }
      const items: Choice[] = [
        {
          label: `Open ${projectKey(s)} in a new window and resume there`,
          detail: c.folder ?? undefined,
          action: 'window',
        },
        { label: 'Show on spacesheep', action: 'spacesheep' },
      ];
      const pick = await vscode.window.showQuickPick(items, { placeHolder: 'This session ran in a folder that is not open' });
      if (pick?.action === 'window') await openInNewWindow(s, c);
      else if (pick?.action === 'spacesheep') await showOnSpacesheep(s);
      return;
    }
    case 'remote': {
      if (!resumeEnabled() || !remoteFor(s) || !offersSshResume(c) || !claudeCanOpen(s)) {
        await showOnSpacesheep(s); // one option is not a choice
        return;
      }
      const items: Choice[] = [
        { label: `Open on ${s.machine} over SSH and resume there`, action: 'window' },
        { label: 'Show on spacesheep', action: 'spacesheep' },
      ];
      const pick = await vscode.window.showQuickPick(items, { placeHolder: `This session ran on ${s.machine}` });
      if (pick?.action === 'window') await openInNewWindow(s, c);
      else if (pick?.action === 'spacesheep') await showOnSpacesheep(s);
      return;
    }
    case 'noTranscript':
      void vscode.window.showInformationMessage(
        c.cwdGone
          ? "This session's folder was removed, so Claude Code can't resume it here."
          : "This session's transcript isn't on this machine.",
      );
      await showOnSpacesheep(s);
      return;
    case 'sdk':
    case 'otherAgent':
      // Claude Code would open a blank session for it (see SDK_ENTRYPOINTS); its page shows it.
      await showOnSpacesheep(s);
      return;
    case 'empty':
      void vscode.window.showInformationMessage('This session never got a prompt — nothing to open.');
      return;
  }
}

// The view's provider; set at activation.
let sessions: SessionsProvider | undefined;

/**
 * A session link's click (src/sessionLink.ts): `vscode://220labs.sheepfold/open?id=<id>`, reached
 * from chat through the link server's redirect. A session the list has opens exactly as a click on
 * its row; one it lacks (a confidential scope's, kept off spacesheep) resumes here when this
 * machine has its transcript from a folder this window has open, and is otherwise explained.
 */
async function openFromLink(uri: vscode.Uri): Promise<void> {
  const id = uri.path === HANDLER_PATH ? handlerId(uri.query) : null;
  const source = linkSource(uri.query);
  const ref = id ? parseSessionRef(source ? `${source}:${id}` : id) : null;
  if (!ref || !sessions) {
    log?.warn(`link: no session in ${uri.toString(true)}`);
    return;
  }
  const provider = sessions;
  // A link may be what started Sheepfold: its first answer is a few seconds off at most.
  if (!provider.loaded) await Promise.race([provider.firstLoad, sleep(25_000)]);
  const hits = matchRef(ref, provider.allSessions);
  const s = hits.length === 1 ? hits[0] : undefined;
  const c = s && provider.classOf(s);
  if (s && c) {
    log?.info(`link: ${s.sessionId}, as its row`);
    await openSession(s, c);
    return;
  }
  const short = ref.id.slice(0, 8);
  if (hits.length > 1) {
    void vscode.window.showWarningMessage(`${short} names ${hits.length} sessions in the list; the link needs more of the id.`);
    return;
  }
  // Older than the list: spacesheep has it by its whole id, as the CLI that printed the link did.
  // A prefix cannot be asked for (`sessions get` takes a whole id); the list was its one chance.
  let spacesheep: boolean | null | 'unasked' = ref.whole ? null : 'unasked';
  if (ref.whole && !provider.missing) {
    const l = await findSession(
      (args, timeout) => runCli(settings().get<string>('cli', 'spacesheep'), args, timeout),
      ref.id,
      ref.source ? [ref.source] : ['claude-code', ...EXTRA_SOURCES],
    );
    if (l.kind === 'found') {
      log?.info(`link: ${ref.id} found by \`sessions get\`, as its row`);
      await openSession(l.s, provider.classifyExtra(l.s));
      return;
    }
    spacesheep = l.kind === 'missing' ? false : null;
    if (l.kind === 'failed') log?.warn(`link: spacesheep did not answer for ${ref.id} (${l.why})`);
  }
  // Not on spacesheep, or it could not be asked: judged as its row would be, from this machine's transcript.
  const t = provider.transcript(ref.id);
  const row = sessionFromTranscript(ref.id, t);
  const kind = t.found ? classify(row, { local: true, folders: workspacePaths(), home: os.homedir(), transcript: () => t, dirExists }) : null;
  log?.info(`link: ${ref.id} not in the list (spacesheep: ${spacesheep ?? 'not reached'}): ${kind?.kind ?? 'no transcript here'}`);
  if (kind?.kind === 'here') {
    await resumeInClaudeCode(ref.id);
    return;
  }
  if (kind?.kind === 'otherFolder' && resumeEnabled()) {
    // No page to offer only when spacesheep said so; unreached, it may have one.
    if (spacesheep === false) unlistedRows.add(row);
    await openInNewWindow(row, kind);
    return;
  }
  const message = unlistedMessage(short, spacesheep, kind);
  if (spacesheep === null && ref.whole) {
    // Unasked, it may have a page after all.
    const pick = await vscode.window.showInformationMessage(message, 'Show on spacesheep');
    if (pick) await showOnSpacesheep({ ...row, source: ref.source ?? 'claude-code' });
  } else {
    void vscode.window.showInformationMessage(message);
  }
}

// The link server (src/linkServer.ts): one per machine, held by the first window that binds the
// port; another window takes it over when it comes to the front after that one closed.
let linkServer: LinkServer | null = null;
let linkStarting = false;
// A pass asked for while one ran (a linkPort change mid-start): run again when it ends.
let linkAgain = false;
let linkDisposed = false;
let linkNote = '';

function linkLog(line: string, warn = false): void {
  if (line === linkNote) return;
  linkNote = line;
  if (warn) log?.warn(line);
  else log?.info(line);
}

/** Whether what holds the port answers `/ping` as Sheepfold's link server. */
function pingIsSheepfold(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    // One overall deadline: a holder that sends headers and then stalls emits neither 'end' nor
    // 'error', and an unsettled ping would leave serveLinks starting for good (the 11-21 review).
    const deadline = setTimeout(() => {
      req.destroy();
      resolve(false);
    }, 2000);
    const req = http.get({ host: '127.0.0.1', port, path: '/ping', timeout: 1000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => {
        if (body.length < 200) body += c.slice(0, 200 - body.length);
      });
      res.on('end', () => {
        try {
          resolve((JSON.parse(body) as { name?: unknown }).name === PING_NAME);
        } catch {
          resolve(false);
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
    req.on('close', () => {
      clearTimeout(deadline);
      resolve(false);
    });
  });
}

async function serveLinks(): Promise<void> {
  if (linkStarting) {
    linkAgain = true;
    return;
  }
  const set = settings().get<number>('linkPort', DEFAULT_LINK_PORT);
  const port = Number.isInteger(set) && set >= 0 && set < 65536 ? set : DEFAULT_LINK_PORT;
  if (linkDisposed || (linkServer && linkServer.port === port)) return;
  linkStarting = true;
  try {
    if (linkServer) {
      await linkServer.close();
      linkServer = null;
    }
    if (port === 0) return linkLog('link server: off (sheepfold.linkPort is 0)');
    // Its 127.0.0.1 would be the remote host's, which no browser on this machine reaches.
    if (vscode.env.remoteName) return linkLog(`link server: not in a ${vscode.env.remoteName} window`);
    const server = await startLinkServer({
      port,
      target: (id, src) => handlerUri(vscode.env.uriScheme, id, src),
      onHop: (id) => log?.info(`link: ${id} sent on to ${vscode.env.uriScheme}://`),
      onError: (e) => log?.warn(`link server: ${e.message}`),
    });
    if (linkDisposed) {
      await server.close(); // the extension stopped while it bound
      return;
    }
    linkServer = server;
    linkLog(`link server: http://127.0.0.1:${port}`);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'EADDRINUSE') linkLog(`link server: not started (${e instanceof Error ? e.message : String(e)})`, true);
    else if (await pingIsSheepfold(port)) linkLog(`link server: port ${port} is served by another window`);
    else linkLog(`link server: port ${port} is held by another program, so session links will not open; set sheepfold.linkPort`, true);
  } finally {
    linkStarting = false;
    if (linkAgain) {
      linkAgain = false;
      void serveLinks();
    }
  }
}

/** The session of a right-clicked row: VS Code hands a menu command the row's `data-vscode-context`. */
function sessionOf(arg: unknown): Session | undefined {
  const id = (arg as { sessionId?: unknown } | undefined)?.sessionId;
  return typeof id === 'string' ? sessions?.sessionById(id) : undefined;
}

/**
 * What Sheepfold's `activate()` returns, for the Regatta extension (`220labs.regatta`): its board
 * rows take a session's label and mark from here and open sessions and pages through it. The
 * contract is apiVersion 1 on each side (src/regattaLink.ts has Regatta's half).
 */
export interface SheepfoldApi {
  readonly apiVersion: 1;
  sessionLabel(id: string): string | null;
  sessionIcon(id: string): vscode.TreeItem['iconPath'] | undefined;
  /** Open a session Sheepfold lists; false when it lists none with that id. */
  openSession(id: string): Promise<boolean>;
  /** A spacesheep page in the mirror's tab when it runs, any other page in the browser. */
  openPage(url: string): Promise<void>;
  /** The session list changed: labels and marks may have. */
  onDidChangeSessions: vscode.Event<void>;
}

export function activate(context: vscode.ExtensionContext): SheepfoldApi {
  marksDir = vscode.Uri.joinPath(context.extensionUri, 'media', 'marks');
  readCli();
  log = vscode.window.createOutputChannel('Sheepfold', { log: true });
  context.subscriptions.push(log);
  void mirrorBase(); // warm the answer the first click needs
  resumePending();
  void serveLinks();
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((e) => {
      if (!e.focused) return;
      resumePending();
      void serveLinks();
    }),
    vscode.window.registerUriHandler({
      handleUri: (uri) =>
        void openFromLink(uri).catch((err: unknown) => {
          const why = err instanceof Error ? err.message : String(err);
          log?.warn(`link: ${why}`);
          // As a row click says it: a click that does nothing must say why.
          void vscode.window.showErrorMessage(`Sheepfold could not open the session: ${why}`);
        }),
    }),
    {
      dispose: () => {
        linkDisposed = true;
        void linkServer?.close();
      },
    },
    { dispose: () => pendingWatches.forEach((t) => clearTimeout(t)) },
  );
  const provider = new SessionsProvider(context.globalState, context.extensionUri, (action) => {
    const open = (setting: string) => vscode.commands.executeCommand('workbench.action.openSettings', setting);
    if (action === 'addSpacesheep') void openWalkthrough('spacesheep');
    else if (action === 'addRegatta') void vscode.commands.executeCommand('sheepfold.addRegatta');
    else if (action === 'openCliSetting') void open('sheepfold.cli');
    else if (action === 'openSettings') void open('sheepfold');
    else void vscode.commands.executeCommand('sheepfold.refresh');
  }, path.join(context.globalStorageUri.fsPath, 'last-sessions.json'));
  sessions = provider;
  // A webview view exists only once it was first shown, and the badge must work before that: a
  // never-shown view is the usual case in a window on other work. So the badge lives on a tree
  // view nothing shows (package.json's `when` is never true), which VS Code still counts for the
  // container's icon (checked on 1.142, 2026-11-04).
  const badgeView = vscode.window.createTreeView('sheepfold.badge', {
    treeDataProvider: { getChildren: () => [], getTreeItem: (e: never) => e },
  });
  const publishToggles = () =>
    void vscode.commands.executeCommand('setContext', 'sheepfold.showAllInactive', provider.showAllInactive);
  publishToggles();

  let timer: NodeJS.Timeout | undefined;
  // The run in flight, and whether someone asked for another while it ran.
  let running: Promise<void> | null = null;
  let again = false;
  // Regatta's board takes its session rows' titles and marks from this list.
  const sessionsChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(sessionsChanged);

  // The nudge: one status-bar item, shown for a while when a session starts needing you or
  // finishes. A click opens that session, or the view when there are several.
  const nudgeItem = vscode.window.createStatusBarItem('sheepfold.nudge', vscode.StatusBarAlignment.Left, 50);
  nudgeItem.name = 'Sheepfold nudges';
  let nudgeTimer: NodeJS.Timeout | undefined;
  const showNudge = (n: Nudge) => {
    nudgeItem.text = nudgeText(n, (s) => provider.label(s));
    nudgeItem.tooltip = n.kind === 'needsYou' ? 'Click to go to it' : 'Finished. Click to go to it';
    nudgeItem.backgroundColor =
      n.kind === 'needsYou' ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    nudgeItem.command =
      n.sessions.length === 1
        ? { command: 'sheepfold.openById', title: 'Open Session', arguments: [n.sessions[0].sessionId] }
        : 'sheepfold.sessions.focus';
    nudgeItem.show();
    clearTimeout(nudgeTimer);
    nudgeTimer = setTimeout(() => nudgeItem.hide(), NUDGE_SECONDS * 1000);
  };

  const publish = () => {
    provider.description = thisMachine();
    void vscode.commands.executeCommand('setContext', 'sheepfold.status', provider.status);
    // Left unset until the first run is over, so a view that hides on it starts shown.
    if (provider.loaded) {
      void vscode.commands.executeCommand('setContext', 'sheepfold.spacesheep', !provider.missing);
      void vscode.commands.executeCommand('setContext', 'sheepfold.spacesheepMissing', provider.missing);
    }
    const groups = provider.groupList;
    const { needsYou } = tally(groups);
    const tip = badgeTooltip(needsYou);
    badgeView.badge = tip ? { value: needsYou, tooltip: tip } : undefined;
    // Rows gone stale must not go on looking current: the stale line wins over the counts.
    provider.line = triedLine(provider.triedAt, provider.connection, Date.now()) ?? (groups.length ? provider.connection.staleLine(Date.now()) : null) ?? countLine(groups);
    provider.post(true);
    if (provider.nudge && settings().get<boolean>('nudges', true)) showNudge(provider.nudge);
    sessionsChanged.fire();
  };
  /**
   * One run at a time. A run someone asked for (the refresh button, the link indicator) while
   * another is in flight is not dropped: the one in flight may have started before what they
   * fixed, so a fresh one follows it. Until 0.12.1 the click was silently ignored, and a run takes
   * up to 20 s. An asked run shows as Checking on the indicator until it is over.
   */
  const refresh = (asked = false): Promise<void> => {
    if (asked) {
      provider.checking = true;
      provider.post();
    }
    if (running) {
      if (asked) again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          const mine = asked || again;
          again = false;
          await provider.refresh();
          if (!again) provider.checking = false;
          if (!provider.connection.failing) provider.triedAt = null;
          else if (mine) provider.triedAt = Date.now();
          publish();
        } while (again);
      } finally {
        provider.checking = false;
        running = null;
      }
    })();
    return running;
  };
  // One timeout at a time, rescheduled after each run, so slow CLI calls never overlap.
  const schedule = () => {
    clearTimeout(timer);
    timer = undefined;
    const seconds = provider.connection.retrySeconds(refreshDelaySeconds(settings().get<unknown>('refreshSeconds', 20), provider.visible));
    timer = setTimeout(async () => {
      // The window that held the link port may have closed with no other window coming to the front.
      if (!linkServer) void serveLinks();
      await refresh();
      schedule();
    }, seconds * 1000);
  };

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('sheepfold.sessions', provider, {
      // Hidden, the page keeps its rows, its scroll and what the user typed.
      webviewOptions: { retainContextWhenHidden: true },
    }),
    badgeView,
    nudgeItem,
    { dispose: () => clearTimeout(timer) },
    { dispose: () => clearTimeout(nudgeTimer) },
    provider.onDidChangeVisible(async (visible) => {
      // Hidden or shown, the list keeps refreshing (the badge and the nudges need it); showing
      // the view refreshes at once and goes back to the faster interval.
      if (visible) {
        await refresh();
      }
      schedule();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('sheepfold.linkPort')) void serveLinks();
      if (e.affectsConfiguration('sheepfold')) {
        void refresh().then(schedule);
      }
    }),
    vscode.commands.registerCommand('sheepfold.refresh', async () => {
      await refresh(true);
      schedule();
    }),
    vscode.commands.registerCommand('sheepfold.search', async () => {
      await vscode.commands.executeCommand('sheepfold.sessions.focus');
      provider.focusSearch();
    }),
    vscode.commands.registerCommand('sheepfold.openById', async (id: unknown) => {
      nudgeItem.hide();
      const s = provider.sessionById(String(id));
      const c = s && provider.classOf(s);
      if (s && c) await openSession(s, c);
      else await vscode.commands.executeCommand('sheepfold.sessions.focus');
    }),
    vscode.commands.registerCommand('sheepfold.toggleHosts', () => provider.toggleHosts()),
    vscode.commands.registerCommand('sheepfold.toggleInactive', async () => {
      await provider.setShowAllInactive(true);
      publishToggles();
    }),
    vscode.commands.registerCommand('sheepfold.addSpacesheep', () => openWalkthrough('spacesheep')),
    // Regatta is its own extension: its listing, where Install is one click.
    vscode.commands.registerCommand('sheepfold.addRegatta', () => vscode.commands.executeCommand('extension.open', REGATTA_ID)),
    vscode.commands.registerCommand('sheepfold.toggleInactiveOff', async () => {
      await provider.setShowAllInactive(false);
      publishToggles();
    }),
    vscode.commands.registerCommand('sheepfold.openInNewWindow', async (arg: unknown) => {
      const s = sessionOf(arg);
      const c = s && provider.classOf(s);
      if (s && c) await openInNewWindow(s, c);
    }),
    vscode.commands.registerCommand('sheepfold.showOnSpacesheep', async (arg: unknown) => {
      const s = sessionOf(arg);
      if (s) await showOnSpacesheep(s);
    }),
    vscode.commands.registerCommand('sheepfold.openInBrowser', async (arg: unknown) => {
      const s = sessionOf(arg);
      if (s) await openInBrowser(s);
    }),
    vscode.commands.registerCommand('sheepfold.openTabInBrowser', async () => {
      const s = sessionInActiveTab();
      if (s) await openInBrowser(s);
    }),
    vscode.window.tabGroups.onDidChangeTabs(updateTabContext),
    vscode.window.tabGroups.onDidChangeTabGroups(updateTabContext),
    vscode.commands.registerCommand('sheepfold.copySessionId', async (arg: unknown) => {
      const s = sessionOf(arg);
      if (s) await vscode.env.clipboard.writeText(s.sessionId);
    }),
    vscode.commands.registerCommand('sheepfold.openOnClaudeAi', async (arg: unknown) => {
      const s = sessionOf(arg);
      if (s?.url) await vscode.env.openExternal(vscode.Uri.parse(s.url));
    }),
    vscode.commands.registerCommand('sheepfold.revealFolder', async (arg: unknown) => {
      const s = sessionOf(arg);
      if (!s?.cwd) return;
      const folder = expandHome(s.cwd, os.homedir());
      if (!fs.existsSync(folder)) {
        void vscode.window.showWarningMessage(`Folder not found: ${folder}`);
        return;
      }
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(folder));
    }),
  );

  void refresh().then(schedule);

  // The Regatta extension, when installed: helm's notes on the rows. Looked for now and on every
  // change to the installed extensions, never awaited here (Regatta looks for Sheepfold the same
  // way; two activations each awaiting the other's would wait for ever).
  const host: LinkHost = {
    getExtension: (id) => vscode.extensions.getExtension(id),
    log: (level, line) => (level === 'warn' ? log?.warn(line) : log?.info(line)),
  };
  // Every offer to add Regatta also keys on its listing being there (REGATTA_LISTED).
  void vscode.commands.executeCommand('setContext', 'sheepfold.regattaListed', REGATTA_LISTED);
  const link = new RegattaLink(host, () => {
    provider.setHelmNotes(link.notes, link.installed);
    // The Add item and the walkthrough step key on it.
    void vscode.commands.executeCommand('setContext', 'sheepfold.regatta', link.installed);
  });
  context.subscriptions.push(link, vscode.extensions.onDidChange(() => void link.look()));
  void link.look();

  return {
    apiVersion: 1,
    sessionLabel: (id) => {
      const s = provider.sessionById(id);
      return s ? provider.label(s) : null;
    },
    sessionIcon: (id) => {
      const s = provider.sessionById(id);
      return s ? iconFor(s) : undefined;
    },
    openSession: async (id) => {
      const s = provider.sessionById(id);
      const c = s && provider.classOf(s);
      if (!s || !c) return false;
      await openSession(s, c);
      return true;
    },
    openPage,
    onDidChangeSessions: sessionsChanged.event,
  };
}

export function deactivate(): void {}
