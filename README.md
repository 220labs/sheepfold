# Sheepfold

A VS Code sidebar that lists your recent coding-agent sessions as
[spacesheep](https://spacesheep.dev) tracks them, grouped by project, with the sessions that
need you first. Click one to go to it.

- A session whose folder is open opens in the Claude Code extension.
- A session run through an Agent SDK opens its spacesheep page: Claude Code cannot open those.
- Every other session opens its page on spacesheep, in a VS Code tab (or your browser, with
  `sheepfold.openIn`).
- Sessions that never got a prompt are hidden: there is nothing to open.

That is all a click does by default: Sheepfold navigates and changes nothing. Resuming a
session from another folder (in a new window) or another machine (over Remote-SSH) is opt-in,
with `sheepfold.resume` (section "Resuming elsewhere").

## Requirements

- **A spacesheep Pro plan or above** ($4.50 a month; Max and Team include it). Sheepfold lists
  the sessions spacesheep's session hooks report, and the free plan has no session hooks: on it
  the sidebar stays empty. Plans: <https://spacesheep.dev/plans>.
- The `spacesheep` CLI (1.26 or later), signed in, with session reporting on. Sheepfold runs
  `spacesheep sessions list`; it holds no credentials of its own.
- The [Claude Code extension](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code)
  for opening sessions on this machine.
- `spacesheep mirror on` (CLI 1.27 or later) for spacesheep pages in a VS Code tab (section
  "spacesheep pages in VS Code"); without it they open in your browser.

VS Code started from the Dock may not see the `PATH` your shell has. If the spacesheep view says
the CLI was not found, set `sheepfold.cli` to its full path.

## Use

Open the Sheepfold icon in the activity bar; its sessions list is the **spacesheep** view. Sessions that need you, are working or are waiting always show:
projects with any of them come first, then the rest by newest session. Inside a project the
active sessions lead; idle and finished ones follow by when they were last active, up to three (or
every one from the last hour, if there are more), then a "N more…" row that shows the rest (click it again
for "show fewer"). The eye button in the view title shows every
idle and finished session at once, or caps them again. Projects with nothing active start
collapsed. Finished sessions older than a day are hidden.

The row under the search counts sessions, `1 wait · 12 work · 30 idle` (wait means it needs you,
work includes one waiting on its own background job, a zero is left out), and each project row
counts its own in the same words. The signal bars before it show the link to spacesheep: green
online, amber reconnecting, blue refreshing, red and struck through offline; click them to retry.

**One branch, one row.** The sessions of one branch (a build, its reviews, its retries, the
landing) are one piece of work, so they show as one row with `+N`, the others folded under it. The
row is the session to look at: one that needs you, then a running one, then an ended one; with job
names read, the work before a review of it; then the latest started. A window still open at its prompt, in any agent, is
never folded, unless it is a launcher's run: one Sheepfold sees was started by a tool, or, with job
names read (below), one named like `build-login`. `main`, `master`, `staging`, `release/…` and other
shared branches are not grouped; `sheepfold.groupByBranch` turns it off.

A **working** session that has said nothing for some twenty minutes, most often because it is
inside one long command, stays active with its mark held still. After three hours without a word
it reads idle.

A session is **waiting** when its turn is over but background tasks it started still run (a CI
check, a build it watches): it will come back on its own. Six hours without a word from it and
it reads idle again. For Claude Code sessions on this machine, Sheepfold also asks Claude Code's
own list of running sessions: one this window saw running whose process is then gone has ended,
whatever spacesheep last heard, and one spacesheep thinks went quiet mid-turn shows Claude
Code's own busy, idle or waiting on you. Other machines' sessions show what spacesheep reports.

Each row's icon is the mark of the model the session runs, drawn by its state:

| State | The mark |
| --- | --- |
| working | in colour, turning |
| needs you | in colour, still, with a blue dot |
| waiting | in colour, still, with an open ring |
| idle (or stale) | in colour, dimmed |
| done | in colour, fainter still |

A finished row says how it ended, where anything says, as one character before its time:
**✓** done and **◌** not done, by spacesheep's summary of the session; **✕** its process is gone
with no end reported (it died or was killed; this machine's Claude Code sessions this window saw
running only, so a new window or a restart starts knowing none). The hover says it in words.

Claude, GPT and Gemini sessions wear their makers' marks, in their colour in every state; any
other model a chip. After the title each row draws one small shape, for every model. Its **shape**
is the model's tier by list price per million output tokens, the one scale all three vendors
share, and its **colour** the session's effort:

| Shape | List price | Today |
| --- | --- | --- |
| Diamond | $40 and up | Fable, GPT Astra |
| Circle | $20 to $39 | Opus, Gemini Argon; a model the table does not know |
| Square | under $20 | Sonnet, Haiku, GPT Sol, Terra and Luna, Gemini Flash and Pro |

| Effort | Colour |
| --- | --- |
| low | blue |
| medium | green |
| high | yellow |
| xhigh | orange |
| max | red |
| unknown | hollow |

Effort comes from the spacesheep CLI if it says, from the model's id (Antigravity reports
`gemini-4-argon-medium`), else from the end of the session's Claude Code transcript or Codex
rollout on this machine, so most sessions on another machine are hollow. A row with no model has
no glyph; the hover gives the model and the effort. `sheepfold.modelStyle` chooses `glyph` (the
default), `name` (`Opus 5.5 · 3m`) or `none`. The Claude and Gemini marks are Simple Icons' (CC0
data), the OpenAI one lobehub's (MIT); all remain their owners' trademarks and only name the model.

### Names

With the [Regatta](#regatta) extension installed (or `sheepfold.jobNames` set to `on`), a name like
`build-login` is read as a kind and a topic: the kind is one emoji, the topic plain words, and the
project's own name is dropped from a title under that project. `build-login`, `app: login` and a
nameless agent run in the worktree `login` all read "login".

| | Kind | | Kind |
| --- | --- | --- | --- |
| 🔧 | `build` | 🔀 | `merge` |
| 🐛 | `fix` | 🧭 | `steer`, a skipper |
| 📐 | `design` | 📋 | `work`, a task |
| 👀 | `see`, a review or check | 🧪 | `probe` |
| 🔍 | `sound`, a sounding | 🌱 | `evolve` |
| 🏁 | `finish`, a landing | 💬 | a conversation |
| | | 🤖 | another agent's run that never said what it is for |

The hover names the kind in words and keeps the full title, and search finds the title.

### Search

The bar on top filters the list as you type. Words match in any order and any case, each in any
field of a session: its title, id, branch, folder, repo, model, machine, state, first ask, digest
and anything else the CLI sends. Wrap a regular expression in slashes for a pattern
(`/^gemini-4/`, `/fix-\d+/`); it ignores case unless you give it flags. A path whose last part is
only flag letters (`/src/vim`) reads as a pattern too: type it without the leading slash. A search reaches every
session fetched, the capped, old and empty ones too, and a row found by a field it does not show
names that field at its right. Enter opens the first row found, Escape clears the bar, the down
arrow walks the rows, and ⌘F (Ctrl+F) or **Sheepfold: Search Sessions** comes back to the bar. The
search covers the newest 100 sessions, plus the newest 20 of Codex and of Antigravity and the newest
50 working and needing you, so a busy day never pushes them out, and says so when more exist.

Rest the pointer anywhere on a row for everything known about the session, after VS Code's own
hover delay (`workbench.hover.delay`). The card goes when the pointer leaves the row, and rows
under it stay clickable; **Copy Session ID** is on the row's right-click menu.

The view's description is this machine's name as the spacesheep CLI reports it (the name given
to `spacesheep connect` or `--machine`, else the host name without `.local`, `.lan` or `.home`);
sessions under that name are this machine's. The server button in the view title adds
`@<machine>` to every row, to tell machines apart at a glance; the tooltip always names the
machine.

Rows fold a machine's name to a small label, in the remote hint (`⇄ mD`) and that button's
`@mB`: two characters (the first, then the next capital or the letter after a `-`, `_`, `.` or
space, else the second: `myDesk` is `mD`, `build-agent` `ba`, `laptop` `la`); two machines that
would share one get three characters, then their full names. `sheepfold.machineLabels` sets any
short text or emoji per machine (`{ "server": "🖥️" }`, the name matched without case or a `.local`
suffix). The tooltip and the view's description keep the full name.

Non-interactive (dispatched) sessions, ones started by another tool rather than typed into, sit
together under a "dispatched (n)" node inside their project, one level deeper, with the same
active-first cap. A session counts as dispatched when its transcript says it ran through the
SDK CLI, or when its title matches `sheepfold.dispatchedTitlePattern` (empty by default; if your
launcher names its runs like "repo: topic · host", `\s·\s\S+$`). For sessions on other machines
only the title can say. The list refreshes every 20 seconds while the view is
visible, at most once a minute while it is hidden (the badge and the nudges need it), and with
the refresh button.

A session started by another session nests under it, wherever its project: open while any of
them needs you or is working, folded otherwise. A row that started an active session stays in
view even when it is idle itself. A chain (a starts b, b starts c) nests flat under a. Sheepfold
learns who started whom from the CLI's `parent_id` (sessionpipe's session field, which works
across machines) or, failing that, a link file the launcher writes on the parent's machine (see
"Child links"); a session whose parent is not in the list stays where it would be without one.

The Sheepfold icon carries a badge with the number of sessions that need you. With nothing
needing you, a line over the list says what is still working, or that all is quiet. When a
session starts needing you or finishes, the status bar says so for 15 seconds ("Baa, app: login
needs you", "Back in the fold: app: login"); click it to go there. `sheepfold.nudges` turns that
off.

Each row says what a click does. After the time, the description carries a hint: `↗ app` (a
folder that is not open here), `⇄ server` (another machine), `no transcript` (the transcript is
not on this machine), `SDK` (run through an Agent SDK or `claude -p`). The tooltip spells it out.

- Folder open here: the session opens in Claude Code.
- `↗ app` and `⇄ server`: the session opens on spacesheep. Claude Code resumes a session only
  when its transcript belongs to the folder (or a worktree of the folder) that is open, so it
  could not open here; with `sheepfold.resume` on, a click offers to open the folder in a new
  window (or over SSH) and resume there.
- `no transcript`: the transcript is not on this machine; the row opens on spacesheep.
- `SDK`: the session ran through an Agent SDK or `claude -p`. Claude Code leaves these out of its
  list and would open a blank session, so the row opens on spacesheep. A dispatched session on
  another machine is not offered the SSH resume either, for the same reason.
- `worktree removed` (or `folder removed`): the session's folder is gone, and Claude Code cannot
  resume a session from a removed worktree; the row opens on spacesheep.
- A nameless session shows the first words of its first prompt, read from the local transcript.
- Sessions with no prompt at all are hidden; `sheepfold.showEmpty` shows them.

"Show on spacesheep" opens the session's own page (`/sessions/<source>/<id>`).

Right-click a session to show it on spacesheep, open it in your browser (to send it messages,
below), copy its ID, open it on claude.ai (when it has a URL) or reveal its folder (local
sessions); with `sheepfold.resume` on, also to open it in a new window.

### spacesheep pages in VS Code

spacesheep.dev does not allow itself inside another page, and a VS Code tab is one. The
spacesheep CLI's mirror serves the same site from this machine, framable and signed in with the
CLI's own key (Google accounts included): `spacesheep mirror on`, CLI 1.27 or later. While it
runs, a spacesheep page (a session's page, and every page you click through to from it) opens in
a VS Code tab; otherwise in your browser, with a one-time note saying so.

- Sheepfold asks the CLI where the mirror runs (`spacesheep mirror status`) and uses it only when
  it mirrors the site the CLI points at; `sheepfold.mirrorUrl` overrides that.
- In a Remote-SSH window the mirror runs on the remote host and VS Code forwards its port. The
  mirror only works on its own port number, so if that port is taken on your machine (say, by
  a mirror of your own), pages open in the browser; `spacesheep mirror on --port <n>` on the
  remote picks another.
- `sheepfold.openIn` set to `browser` opens every page in your browser.
- "Open on claude.ai" always opens your browser.
- **Messages to a session are sent from the browser.** A session page's Session tab signs each
  message with a passkey made for the spacesheep site, and a page served from the mirror
  (`localhost`) cannot use it, so in a VS Code tab the page reads but cannot send. The speech
  bubble in the tab's title bar (and "Open in Browser" on a row's menu) opens the same session
  on the spacesheep site in your browser, where sending works. The tab's own "open in browser"
  button opens the mirror's address, where sending fails too. The fix that makes the tab itself
  send is proposed to spacesheep in `docs/talk-from-tab-2026-10-16.md`.

### Resuming elsewhere (opt-in)

Set `sheepfold.resume` to `true`. A session from another folder then offers "Open app in a new
window and resume there"; a session on another machine offers "Open on server over SSH and
resume there" once the machine is in `sheepfold.remotes`. For other machines, add the machine to `sheepfold.remotes`, keyed by the name the list shows:

```json
"sheepfold.remotes": {
  "server": { "sshHost": "server", "home": "/home/me" }
}
```

`sshHost` is the host as Remote-SSH names it; `home` is that machine's home directory, which a
leading `~` in the session's folder expands to. Sheepfold declares itself a workspace
extension, so in a Remote-SSH window it runs on the remote host and sees that machine's
sessions as local. Install it there once (Extensions, "Install in SSH: server"). On the
remote, the spacesheep CLI must be signed in only to see the list in that window; resuming a
session after the window opens needs no CLI.

Known limit: the hand-over to the new window is a small file, `~/.sheepfold/pending.json`, written
on the host where the new window's extension runs (it is not VS Code storage, which is per
profile). For a Remote-SSH click Sheepfold writes it with `ssh -o BatchMode=yes <sshHost>`, so
the machine needs ssh key access without a password prompt. If that fails, Sheepfold shows
ssh's error and offers "Show on spacesheep" instead of opening a window that cannot resume.
The window resumes the session within two minutes of the click; the file is deleted once Claude
Code has taken the open command there, or once it goes stale. A folder already open in another
window is not opened twice: VS Code brings that window forward, and the session resumes there.
A window that cannot resume (Claude Code missing, or not starting) says so and offers to try
again. A local hand-over that no window took is removed after two minutes, and the window you
clicked in says so.

### Session links

`sheepfold-link` prints one line per session, for a chat message or a hand-over, shaped like a
pull-request link:

```
[Fix the build](http://127.0.0.1:4281/session/0b1c2d3e-4f50-4617-8899-aabbccddeeff) · 0b1c2d3e · laptop
```

A click on the link does what a click on the session's row does: a session from a folder open in
this window resumes in Claude Code, any other opens its spacesheep page.

```bash
node out/linkCli.js <id> [<id> ...]    # in a checkout: bin/sheepfold-link <id>
```

An id is the session's, `<source>:<id>`, its first 8 characters, or a link this printed; with
none, it names the session it runs in (`$CLAUDE_CODE_SESSION_ID`). In the installed extension the
script is `out/linkCli.js` in its folder. The title is the one the row shows: spacesheep's, else
this machine's transcript's (a name given before its first prompt, else that prompt; see
Confidential folders). A session spacesheep does not list says
`not on spacesheep`; one that could not be asked, `spacesheep not reached`.

- **Why a localhost link.** Claude Code's chat drops a `vscode://` link's address (it keeps
  http, https and mailto), and VS Code lets only its own extensions catch an http link before
  the browser does. So Sheepfold serves one route on `127.0.0.1` while VS Code runs, and it
  answers with a redirect to Sheepfold's own `vscode://220labs.sheepfold/open?id=…`. Your browser
  may ask whether to open VS Code (Chrome can be told to always allow it), and VS Code asks once
  whether Sheepfold may open the link (tick "Do not ask me again"). VS Code hands it to the
  window last in front: the one you clicked in. A session older than Sheepfold's list is asked
  for by its id, and opens as its row would.
- **One port for every machine.** The link carries the port, `sheepfold.linkPort` (4281); keep it
  the same wherever links are read. The first window to start holds it; when that window closes,
  another takes it over when it comes to the front or at its next refresh. `0` turns the server
  off. Only a local window serves it: in a Remote-SSH, WSL or container window Sheepfold runs on
  the other host, so links need a local window open too. A link to a Codex or Antigravity
  session says so (`?source=codex`), so its page is the right one.
- **Confidential folders.** `--confidential <dir>` (repeat it) or `SHEEPFOLD_CONFIDENTIAL`
  (folders separated as in `PATH`) names folders whose sessions' titles are never printed:
  the line says `(confidential scope)`. Once any is set, a session whose folder is unknown is
  treated the same way. With neither, a title that only this machine's transcript gives is not
  printed either, as a session kept off spacesheep is often kept off for its scope; set
  `SHEEPFOLD_CONFIDENTIAL=none` to print those. An empty value counts as unset, so a setup line
  whose generator printed nothing hides titles rather than showing them.
- `--page` links the spacesheep page instead, for a reader without Sheepfold; `--port` and
  `--cli` (or `SHEEPFOLD_LINK_PORT`, `SHEEPFOLD_CLI`) say where the link server and the
  spacesheep CLI are.

### Child links

Any tool that starts a session on behalf of another writes one file per child, on the machine
where the parent runs:

```
~/.sheepfold/children/<child session id>.json    {"parent": "<parent session id>"}
```

Sheepfold only reads these (each file once, until it changes); the tool that writes them owns
pruning. A link from another machine is not visible here, so a parent on this machine and a
child on another nest only when the link is written on this machine.

## A tool that is not installed

Sheepfold shows what it finds. Without the spacesheep CLI the **spacesheep** view says the CLI
was not found, with a button to get spacesheep. Until the Regatta extension is in the stores, Sheepfold
offers no way to add it; from then on the welcome gets a Get Regatta button, and the `…` menu of the
spacesheep view has **Add regatta…** while Regatta is not installed, opening its listing.
**Add spacesheep…** (the welcome's button, or the command palette while the CLI is missing)
opens the "Get started with Sheepfold" walkthrough (Help, Welcome) at spacesheep's step.

## Regatta

The regatta view (helm's board) and the Meetings view are the
[Regatta](https://github.com/220labs/regatta) extension's (`220labs.regatta`) since 0.9.0; they
were Sheepfold's before. The two extensions find each other at run time and neither needs the
other. With both installed, a session the board says stalled reads `stalled` in the spacesheep
view, and a ship's skipper reads `skipper`, the tooltip saying why; the board's session rows take
their titles and marks from Sheepfold, and open sessions and spacesheep pages as a click here
does. Without Regatta no row carries a helm word.

For an extension that wants the same: Sheepfold's `activate()` returns an API (`apiVersion: 1`,
`sessionLabel`, `sessionIcon`, `openSession`, `openPage`, `onDidChangeSessions`), and it reads
helm's notes from Regatta's (`apiVersion: 1`, `helmNotes`, `onDidChangeHelmNotes`); a peer with
another `apiVersion` is used as absent.

## Screenshots

Never from real sessions. In a checkout of the repository (the script is not in the installed
extension; macOS or Linux), point `sheepfold.cli` at `scripts/demo-cli.js` (full path) and set
`sheepfold.refreshSeconds` to 5: it prints twelve synthetic sessions in three projects, and runs a
60-second loop in which one session starts needing you and another finishes, so both nudges show.
Local rows say `no transcript`, since no transcript exists for them.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `sheepfold.cli` | `spacesheep` | The CLI to run. A bare name is looked up on `PATH`. |
| `sheepfold.refreshSeconds` | `20` | Refresh interval while the view is visible; hidden, at least 60 s. |
| `sheepfold.hideDoneAfterHours` | `24` | Hide finished sessions older than this. `0` shows all. |
| `sheepfold.localMachines` | `[]` | Machine names to treat as this machine, besides the host name. |
| `sheepfold.openIn` | `editor` | Where spacesheep pages open: `editor` (a VS Code tab, through the mirror while it runs) or `browser`. |
| `sheepfold.mirrorUrl` | empty | The mirror's base URL. Empty: ask the CLI (`spacesheep mirror status`). |
| `sheepfold.remoteSessionPath` | `/sessions/{source}/{id}` | Path for "Show on spacesheep". Placeholders `{source}`, `{id}`, `{machine}`. |
| `sheepfold.linkPort` | `4281` | Port of the session-link server on `127.0.0.1` (see Session links). `0` turns it off. |
| `sheepfold.remoteOpenIn` | `simpleBrowser` | Deprecated: use `sheepfold.openIn`. `external` still means the browser while `openIn` is unset. |
| `sheepfold.inactivePerGroup` | `3` | Idle and finished sessions shown per project (and per dispatched node). Active ones always show. `0` shows none until expanded. |
| `sheepfold.groupByBranch` | `true` | One row per branch, its other sessions folded under it. |
| `sheepfold.jobNames` | `auto` | Read names like `build-login` as an emoji and a topic: `auto` (with the Regatta extension), `on` or `off`. |
| `sheepfold.dispatchedTitlePattern` | empty | Regex for titles of dispatched sessions. Empty: the title is not tested. |
| `sheepfold.showEmpty` | `false` | Show sessions that never got a prompt. |
| `sheepfold.claudeConfigDir` | empty | Claude Code's config directory (where transcripts live). Empty: the `CLAUDE_CONFIG_DIR` entry of the Claude Code setting `claudeCode.environmentVariables`, else the environment variable, else `~/.claude`. |
| `sheepfold.resume` | `false` | Offer to resume sessions from other folders (new window) or machines (Remote-SSH). Off: clicks only navigate. |
| `sheepfold.nudges` | `true` | Status-bar nudge for 15 seconds when a session starts needing you or finishes. |
| `sheepfold.modelStyle` | `glyph` | How a row says its model: `glyph` (one drawn shape, for every model), `name` (`Opus 5.5 · 3m`) or `none`. The icon is the model's mark either way. |
| `sheepfold.showModel` | `true` | Deprecated: use `sheepfold.modelStyle`. `false` still means `none` while that is unset. |
| `sheepfold.machineLabels` | `{}` | A short label per machine for rows: `{ "server": "🖥️" }`. Without one, two characters of its name (`myDesk` is `mD`). |
| `sheepfold.remotes` | `{}` | Machines reachable over SSH: `{ "<machine>": { "sshHost": "...", "home": "..." } }`. |

## Install

From the VS Code Marketplace: search for "sheepfold" in the Extensions view. Or build the
package from a checkout (the check renders the icon with Chrome) and install the `.vsix`:

```bash
npm ci && npm run check
code --install-extension sheepfold-*.vsix
```

## Not in this version

Paging past the newest 100 sessions (and the extra pages section "Search" names), in the list or in a search.

## License

MIT
