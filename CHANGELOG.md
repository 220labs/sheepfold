# Changelog

## 0.13.0

- Marketplace releases can use Trusted Publishing from the public repository's `main`, with a
  separate publishing job and no stored token. Both jobs use Node 22 for the pinned `vsce`.
  The setup script refuses to finish while extra branch or tag policies allow deployment; it
  leaves those policies for review and stops on failed API reads or writes.
- Marketplace setup explicitly targets `github.com` for every API read and write, even when
  `GH_HOST` selects an enterprise host.
- **Running sessions no longer hide as idle.** spacesheep calls a session stale after some twenty
  minutes without an event, and one long command passes that: a working one now stays active, its
  mark still, for three hours. The working and needs-you sessions are also read on their own, so one
  silent for longer than the newest hundred reach back still shows.
- **One branch, one row.** A build, its reviews, its retries and its landing fold under the session
  that matters now, with `+N`. `sheepfold.groupByBranch` turns it off.
- **Sorted by last active.** Below the active rows, idle and finished sessions mix by when they
  were last active, and everything from the last hour shows. Idle used to sit above finished.
- **Names in one form.** With the Regatta extension, `build-login` reads 🔧 login, `finish-login` 🏁
  login, and a title drops the project it is already under. `sheepfold.jobNames` is `auto`, `on`
  or `off`.
- **A shorter status row.** The connection's signal bars lead it, with no word: green online, amber
  reconnecting, blue refreshing, red and cut offline; the tooltip says the rest. The line beside
  them counts sessions as `1 wait · 12 work · 30 idle`, showing it even when something needs you,
  and each project row counts in the same words. A zero is left out.

## 0.12.1

- **The list stays connected while spacesheep moves its CLI to server calls.** Since 2026-11-25 the
  CLI's `sessions list` and `sessions get` can run a new server call that prints YAML and leaves out
  each session's state, folder, repo and model; the view read "not JSON" and went offline, on and off.
  Sheepfold now runs the CLI's own commands, through the CLI's `SPACESHEEP_DOORS_FILE` with an empty
  table (`resources/no-doors.json`); a table of your own in that variable still wins.
- **Waiting.** A session whose turn is over while background tasks it started still run (a CI
  check, a build it watches) is waiting: active, always shown, its mark still with an open ring.
  Six hours without a word from it and it reads idle again.
- **Sessions that ended show as ended.** For Claude Code sessions on this machine Sheepfold reads
  Claude Code's own list of running sessions: one seen running whose process is then gone is done,
  however long spacesheep has had it idle or working, and one spacesheep thinks went quiet mid-turn
  shows Claude Code's own busy, idle or waiting on you. A session Sheepfold never saw in that list
  (another config folder, an older Claude Code) keeps spacesheep's state, and one moved to the
  background still counts as running.
- **How a session ended.** A finished row leads its time with ✓ (done) or ◌ (not done), from
  spacesheep's summary, or ✕ (its process is gone with no end reported); the hover says it in words.
- **Idle sessions from the last hour always show**, above "N more…", whatever the cap. Idle still
  sorts above finished: a session idle for hours is one to look at.
- **Refresh does something you can see.** A refresh asked for while one was running used to be
  dropped; now a fresh run follows, the indicator says Checking until it is over, and a retry that
  fails says so over the list, with what came back.

## 0.12.0

- **Session links.** `sheepfold-link <id>` (in the extension, `out/linkCli.js`) prints a session as
  one line, `[title](link) · id · machine`, for chat and hand-overs. A click opens it as a click on its
  row does: through a small server Sheepfold runs on `127.0.0.1:4281` (`sheepfold.linkPort`) that
  passes the click on to Sheepfold's new `vscode://220labs.sheepfold/open?id=…` handler, since Claude
  Code's chat drops `vscode://` links. Sessions from folders named confidential (`--confidential`,
  `SHEEPFOLD_CONFIDENTIAL`) never show their titles, nor, while none are named, does a title only a
  local transcript gives. `SHEEPFOLD_CONFIDENTIAL=none` turns that off; an empty value counts as unset.

## 0.11.2

- **No offer to add Regatta until it is in the stores.** The walkthrough's Add Regatta step, Add
  regatta… in the view's menu and the palette, and the welcome's Get Regatta button opened a store
  listing that does not exist yet. They stay hidden until the Regatta extension is published.

## 0.11.1

- **Codex and Antigravity sessions stay in the list on a busy Claude Code day.** The list was the
  newest 100 sessions of every kind, so a few hours of Claude Code pushed the morning's Codex and
  Antigravity sessions off it. Each of those now gets 20 rows of its own, read at the same moment
  as the list and merged into it, a session on both counted once. If one of those reads fails, the
  rest of the list is untouched and that kind keeps the rows it last had, for five minutes at most.
- **The search line counts honestly.** With more sessions than were read, it said "of the newest
  100"; the list is now those plus the other harnesses' own, so it says "of 140 recent sessions".

## 0.11.0

- **A lost connection no longer takes the list with it.** A failed refresh used to empty the view,
  so one dropped request swapped the rows for an error and the next good one swapped them back.
  The rows now stay, in place and clickable, and a window opened with no connection shows the last
  good list. One failure shows nothing and is retried in 3 seconds; retries then come at 5 and 10
  seconds before the normal interval.
- **A connection status** under the search bar says Online, Reconnecting or Offline beside signal bars
  in the text's grey, in a slot of one width, in a row that is always there, so no state moves the
  view. Hover for the reason, click to retry. Offline, the rows dim a little and the row says when the list was last heard.
- **An error screen of its own**, for when there are no rows to keep: the big Sheepfold logo and
  words that fit the failure (no connection, not signed in, or the CLI failing), with the CLI's own
  words in small print. The other empty views wear the logo too.
- **Working marks take turns.** A mark makes a move and then rests upright, and each session has a
  gait of its own: a turn, a turn the other way, a double turn, or a turn with a look back, each
  settling like a needle, at its own pace. No rest outlasts three seconds, so a working mark is
  always caught moving. Reduced motion stops them. Regatta's board gets the rest, in one rhythm: a
  tree icon is a plain image.
- **A refresh glides.** Rows slide to their new places, new ones fade in, gone ones fade out, and a
  changed mark fades to its new look. What you do yourself, a search or a click, still lands at once,
  and reduced motion turns it off.
- **A session that needs you keeps its full-size mark.** It used to shrink to 83% with an amber dot.
  The dot is now the blue Claude Code gives a session waiting on you, and a gap is cut round it.
- **One green.** Medium effort's glyph now wears the same green as GPT's mark, and every glyph dims
  with its row's mark, so a resting GPT row is one green too.

## 0.10.0

- **Search.** A bar over the list filters it as you type: words in any order, or `/a pattern/`,
  across every field of a session, its id included. It reaches the capped, old and empty rows,
  and a row found by a field it does not show names that field. New command **Sheepfold: Search
  Sessions**.
- **A hover on the whole row.** After `workbench.hover.delay`, the card shows everything the CLI
  reports, the digest and any field it adds later included. It closes on leaving the row or on a
  click, never jumps to the next row, and takes no pointer, so the rows under it stay usable.
- The spacesheep view is a webview now, under its old id, so layouts stay: a tree view can hold
  neither an input nor a hover past its label. The activity-bar badge moved to a hidden tree view,
  and still shows in a window that never opened the view.
- **GPT and Gemini get the glyph.** Every model's row carries it, and no name crowds the row. It
  is drawn now, not an emoji, and follows the title. The shape is the model's tier by list price
  per million output tokens: a diamond (the heart until now) from $40
  (Fable and GPT Astra, $50), a circle from $20 (Opus 5.5 and Gemini 4 Argon, $20 from 2026-12-01),
  a square below (Sonnet and GPT Sol $10, GPT Terra $5, Gemini Flash $7.50, Haiku and GPT Luna $0.50).
  Prices as of 2026-11-04, from Anthropic's and Google's pricing pages; OpenAI's from secondary sources, GPT-6.1 Sol assumed to price as GPT-6 Sol. Effort reads from a Gemini id's level and from Codex's rollouts; Codex's `ultra` is red, an unknown effort hollow.
- **Headless Codex runs show.** A run reports no turns and no title while it works, so every one
  was hidden as "never got a prompt"; for agents other than Claude Code, a tool call or a live
  state now says it ran. Such a row is
  named for its worktree, and Codex's injected `# AGENTS.md instructions…` is no longer taken for a
  title. A Codex or Antigravity row on this machine no longer claims its transcript is missing, and
  a click shows it on spacesheep.
- **Marks.** An idle or finished mark keeps its colour, dimmed: in plain ink, Claude's burst was the
  Sheepfold logo at 16 px. GPT sessions wear OpenAI's mark instead of a hexagon, any other model a
  chip instead of a ring, and an Antigravity session with no model yet the Gemini mark.

## 0.9.0

- The **regatta** view (helm's board) and the **Meetings** view moved to the Regatta extension
  (`220labs.regatta`, built in the regatta repo); Sheepfold keeps the **spacesheep** view. Gone
  with them: their commands, the meeting nudge and the `sheepfold.regatta.enabled`, `.cli`,
  `.boardFile` and `.perSection` settings (Regatta has its own). Sheepfold no longer runs the
  `regatta` CLI.
- helm's word on a session row (`stalled`, `skipper`, the reason in the tooltip) now comes from
  the Regatta extension's API when it is installed; without it no row carries one. Sheepfold
  looks for it at startup and whenever extensions are installed or removed, and uses it only when
  it speaks `apiVersion: 1`.
- Sheepfold's `activate()` returns an API of its own (`apiVersion: 1`: `sessionLabel`,
  `sessionIcon`, `openSession`, `openPage`, `onDidChangeSessions`), so the board's session rows
  keep Sheepfold's titles and marks and open sessions as a click here does. Neither extension
  depends on the other.
- **Add regatta…** opens the Regatta extension's listing; the walkthrough's Regatta step says to
  install it.
- The spacesheep view no longer hides without its CLI while Regatta is installed: it is
  Sheepfold's only view, and its container would vanish with it, the CLI-missing welcome too.

## 0.8.0

- The views are named for what feeds them: **spacesheep** (the sessions list, was "Sessions") and
  **regatta** (helm's board, was "Board"), each with its logo (`media/spacesheep.svg`, Sheepfold's
  own drawing of a sheep under a star; `media/regatta.svg`, Regatta's mark drawn for 16 to 24 px,
  taken from Regatta's design work, one attribute dropped). The view ids are
  unchanged, so layouts you moved around stay.
- A session row starts with one glyph instead of the model's name: its shape is the model's tier
  (Opus a circle, Sonnet and Haiku a square, Fable a heart; a model that is not Claude's keeps its name) and its colour
  the session's effort (low blue, medium green, high yellow, xhigh orange, max red, unknown white):
  `🟡 3m ⇄ mD`. Effort is read from the end of the session's transcript on this machine (the newest
  turn's; the tail is read again only when the file grew), or from the spacesheep CLI if it ever
  sends one; a session on another machine is white. The tooltip adds an `Effort` line.
  `sheepfold.modelStyle` (`glyph`, `name`, `none`) replaces `sheepfold.showModel`, which is
  deprecated: `false` still means `none` while `modelStyle` is unset.
- Machine names are folded to a small label in a row (`⇄ mD`, and `@mB` from the host button): the
  first character plus the next capital or the one after a separator (`myDesk` is `mD`,
  `build-agent` `ba`, `laptop` `la`); two machines that would share one get three characters, then
  their full names. New setting `sheepfold.machineLabels` sets any short text or emoji per machine.
  The tooltip and the view's description keep the full name.
- A tool that is not installed takes no sidebar space. Without the spacesheep CLI the spacesheep
  view hides, unless Regatta is not there either (a container with no view would vanish), when it
  stays with a short welcome; without Regatta the regatta and Meetings views were already hidden.
  Each stays one click away: **Add regatta…** (the spacesheep view's `…` menu) and **Add
  spacesheep…** (the regatta view's) open a "Get started with Sheepfold" walkthrough at that
  tool's step, and the welcome has the same two buttons. Regatta installed later is found when
  the window next takes focus.

## 0.7.0

- A session's icon is its model's mark, drawn by its state: in colour and turning while it
  works, in colour and still with a warning dot while it needs you, in the theme's ink while idle,
  outlined and faded once done. Claude and Gemini have their marks (Simple Icons' data); GPT and
  Codex a hexagon; any other model a ring. Rows start with the model's name (`Opus 5.5 · 3m`;
  `sheepfold.showModel`), and the tooltip gives the name and the id. The marks are generated
  into `media/marks/` (`npm run marks`), and a test fails when one is stale.
- Regatta: a Board view (helm's board as sections in the order they are acted on, each one level
  of rows, newest first, five above the fold: a doc's questions in one row, a ship in one row)
  and a Meetings view (the navigator: the meeting it listens to, the next
  ones, start, stop, the brief), each shown only where the `regatta` CLI has the module. Session
  rows say `stalled` or `skipper` when helm does. A status-bar nudge offers to start the navigator
  from five minutes before a meeting. New settings: `sheepfold.showModel`,
  `sheepfold.regatta.enabled`, `sheepfold.regatta.cli`, `sheepfold.regatta.boardFile`,
  `sheepfold.regatta.perSection`.
- Any spacesheep page, not only a session's, opens in the mirror's tab (a doc's course page from
  the Board view).

## 0.6.0

- "Open in Browser": a button in the title bar of the VS Code tab a session page opened in, and
  an item on a row's menu, open the session on the spacesheep site in your browser. A page in a tab
  comes through the mirror (`localhost`), where the Session tab's passkey cannot sign, so
  messages to a session are sent from the browser (`docs/talk-from-tab-2026-10-16.md`).
- A session run through an Agent SDK (`entrypoint` `sdk-cli`, `sdk-ts` or `sdk-py`; a forked
  or dispatched run, say) opens its spacesheep page. Claude Code leaves these out of its session
  list, and its open command then started a blank session instead. The row says `SDK`.
  A dispatched session on another machine is no longer offered the SSH resume, for the same
  reason (its transcript is not here to tell).
- spacesheep pages open in a VS Code tab through the CLI's mirror (`spacesheep mirror on`, CLI
  1.27+), found by asking the CLI (`spacesheep mirror status`) instead of probing port 4280,
  where anything that answered was taken for it. Without a mirror they open in the browser.
  New setting `sheepfold.openIn`: `editor` (default) or `browser`; `sheepfold.remoteOpenIn` is
  deprecated, and its `external` is still honoured. `sheepfold.mirrorUrl` is now an override,
  empty by default.
- Works beyond the author's setup:
  - Windows: an npm-installed CLI (a `.cmd` shim) runs; paths with `\` and either drive-letter
    case match the open folders, so worktree sessions open in Claude Code.
  - This machine is the name the CLI reports it under (`connect`/`--machine`), and a host name
    loses `.lan` and `.home` as well as `.local`, as the CLI does.
  - A CLI pointed at another site (`SPACESHEEP_APP_ORIGIN`, `appOrigin`) points the pages there.
  - `sheepfold.dispatchedTitlePattern` is empty by default; the README gives the old value as an
    example.
  - No Simple Browser (some VS Code builds): pages open in the browser instead of an error.
- Resuming elsewhere (`sheepfold.resume`), from the review of 2026-10-10:
  - A folder already open in another window resumes there: VS Code brings that window forward
    and it takes the hand-over on focus. A folder open in this window resumes here.
  - The new window starts Claude Code itself rather than waiting for it, keeps the hand-over
    until the session has opened, and says so with "Try again" when it cannot.
  - A local hand-over no window took is removed after two minutes, and the window you clicked
    in says so.
  - A remote folder with `#`, `?` or `%` in its path opens that folder.
- Faster with many sessions: a transcript is looked for in its own project folder before every
  folder is listed, a scan that found the first prompt is not redone as the session grows, and
  only the first 200 characters of that prompt are kept.
- A child link caught half-written by its launcher shows once complete, and a rewrite within the
  same second is read again.
- `npm run icon` shows Chrome's own error when no PNG comes back.

## 0.5.5

- The list keeps refreshing while the view is hidden, at most once a minute, so the badge and
  the nudges work when you are not looking at the sidebar.
- A loop in parent links, or a chain deeper than 32, no longer hides sessions.
- A session first seen already needing you nudges too.
- A row's tooltip says what a click does with `sheepfold.resume` off.
- A row that started an active session opens again when it turns active.
- `sheepfold.cli`, `claudeConfigDir` and `remotes` are machine settings, and Sheepfold does not
  run in an untrusted workspace: a folder's settings cannot choose the program it runs.
- "Show all" and "Cap" set the state rather than flip it.

## 0.5.4

- A 128 px PNG icon for the Marketplace and Open VSX, rendered from `media/icon.svg` into the
  ignored `build/` by `scripts/render_icon.js` (headless Chrome) at every check; a coral gallery
  banner.

## 0.5.3

- The name is lowercase, `sheepfold`, as the lab writes its tools; the listing's description and
  keywords are set. "Baa" lost its exclamation mark.
- `scripts/build_icons.py` writes every icon SVG (`npm run icons`); `scripts/demo-cli.js` prints
  synthetic sessions for screenshots (README, "Screenshots").

## 0.5.2

- A session nests under its parent when the CLI reports `parent_id` (sessionpipe's session
  field), which works across machines; the local link file is the fallback.

## 0.5.1

- The icon is spark wool: a woolly sheep whose fleece breaks into spark rays, picked from four
  candidates (`scripts/build_icons.py` draws all four).

## 0.5.0

- An icon: a woolly sheep under a spark-shaped star, in the activity bar (`media/sheepfold.svg`);
  the colour tile is `media/icon.svg`.
- A session started by another nests under it, read from `~/.sheepfold/children/<id>.json`
  (README, "Child links"). A row whose child is active stays in view.
- The activity-bar icon shows how many sessions need you; with none, a line over the list says
  what is working or that all is quiet.
- Status-bar nudge for 15 seconds when a session starts needing you or finishes; a click goes
  there (`sheepfold.nudges`).
- Wool in the copy where no state word lives: "N more in the fold…", the empty and error
  messages. State names are unchanged.

## 0.4.0

- Navigation only by default: a session in this workspace opens in Claude Code; every other
  session opens its spacesheep page. Resuming in a new window or over SSH, and the
  "Open in new window" menu entry, need `sheepfold.resume` (default off).

## 0.3.1

- "Show on spacesheep" opens the session's own page, `/sessions/{source}/{id}`, instead of
  the sessions list (`sheepfold.remoteSessionPath`).

## 0.3.0

- Working and needs-you sessions always show, and projects that have them come first. Idle and
  finished sessions are capped per project (`sheepfold.inactivePerGroup`, default 3) behind a
  "N more…" row; an eye button in the view title shows them all. Projects with nothing active
  start collapsed.
- Non-interactive (dispatched) sessions nest under one "dispatched (n)" node in their project,
  detected from the transcript's entrypoint or a title pattern
  (`sheepfold.dispatchedTitlePattern`).
- The view shows this machine's name; a server button adds `@<machine>` to every row.

## 0.2.1

- The hand-over to a freshly opened window is a file, `~/.sheepfold/pending.json`, on the host
  where the window runs (VS Code storage is per profile and silently missed). Over SSH it is
  written with `ssh -o BatchMode=yes`; on failure Sheepfold shows the error and offers spacesheep.
- A session whose folder was removed is no longer `here`: Claude Code opens a removed worktree
  blank. It shows `worktree removed` and opens on spacesheep.

## 0.2.0

- Every row is classified by whether a click can open it, and shows it: `↗ <repo>` for a folder
  that is not open, `⇄ <machine>` for another machine, `no transcript`. The tooltip says what a
  click does.
- Clicks never open a blank Claude Code: a session from another folder opens that folder in a
  new window and resumes there; a session on another machine can open over Remote-SSH
  (`sheepfold.remotes`); the rest open on spacesheep.
- Sessions that never got a prompt are hidden (`sheepfold.showEmpty`); nameless ones are labelled
  with their first prompt, read from the local transcript.
- Context menu: Open in New Window, Show on spacesheep.
- Settings: `sheepfold.showEmpty`, `sheepfold.claudeConfigDir`, `sheepfold.remotes`.
- Declared a workspace extension, so it runs on a Remote-SSH host.

## 0.1.0

- Sidebar of recent coding-agent sessions from `spacesheep sessions list`, grouped by project,
  needs-attention first, refreshed while visible.
- A session on this machine opens in the Claude Code extension; one on another machine opens
  through the local `spacesheep mirror` in VS Code's Simple Browser.
- Context menu: copy session ID, open on claude.ai, reveal folder.
