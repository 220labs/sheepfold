// What a session is for, read from its name. A launcher that names its runs `<verb>-<topic>`
// (`build-login`, `see-review-login`) says it in the title; a row then draws the verb as one
// emoji and keeps its width for the topic. Regatta's dispatch names runs this way, so the names
// are read when the Regatta extension is installed, or when `sheepfold.jobNames` is `on`: titles
// are the user's own, and no convention is assumed for anyone else. Never imports `vscode`.

import type { Session } from './model';

/** A verb's emoji and the words its tooltip says. */
export interface Verb {
  icon: string;
  words: string;
}

/** Regatta's session verbs (`regatta session-name --verbs`). A verb it adds is one line here. */
export const VERBS: ReadonlyMap<string, Verb> = new Map([
  ['build', { icon: '🔧', words: 'build' }],
  ['fix', { icon: '🐛', words: 'bug fix' }],
  ['design', { icon: '📐', words: 'design' }],
  ['see', { icon: '👀', words: 'review or check' }],
  ['sound', { icon: '🔍', words: 'sounding' }],
  ['finish', { icon: '🏁', words: 'landing' }],
  ['merge', { icon: '🔀', words: 'merge' }],
  ['steer', { icon: '🧭', words: 'skipper' }],
  ['work', { icon: '📋', words: 'task' }],
  ['probe', { icon: '🧪', words: 'probe' }],
  ['evolve', { icon: '🌱', words: 'evolve pass' }],
]);

/** A session with a name of its own that is no launcher's job: a conversation someone holds. */
export const WINDOW: Verb = { icon: '💬', words: 'conversation' };
/** Another agent's run that never said what it is for (its first message was boilerplate). */
export const UNNAMED: Verb = { icon: '🤖', words: 'agent run, purpose not named' };

/** What an agent injects as its first message: Codex's opens with the project's AGENTS.md, not the ask. */
export const INJECTED_ASK = /^#\s*AGENTS\.md instructions/i;

/** Verbs that look at another run's work: behind that work when both are in one state (foldJobs). */
const LOOKERS: ReadonlySet<string> = new Set(['see', 'probe']);

export interface JobName {
  verb: string;
  topic: string;
}

/**
 * `build-queue-rank` → build, `queue-rank`; null for a name that leads with no verb. Only the first
 * word is read: a run with no name of its own is titled by its first message, which opens with the
 * name and goes on ("fix-login Build the task in the brief…"). That word must be whole, in
 * Regatta's alphabet (anything its names keep: `build-bump-to-v1.2`; never `_`, `/`, `·` or `:`), so
 * `fix-login: do it` is a person's title, not a job.
 */
export function parseJobName(title: string | null | undefined): JobName | null {
  const m = /^([a-z]+)-([\p{L}\p{N}][^\s_/·:]*)(?=\s|$)/u.exec((title ?? '').trim());
  return m && VERBS.has(m[1]) ? { verb: m[1], topic: m[2] } : null;
}

export function isLooker(s: Pick<Session, 'title'>): boolean {
  const job = parseJobName(s.title);
  return job !== null && LOOKERS.has(job.verb);
}

export interface RowName {
  verb: Verb;
  label: string;
}

/**
 * A row's name in one form whatever started it: an emoji for what it is for, then the topic in
 * plain words. `build-queue-rank`, `app: queue rank` and a nameless run in the worktree
 * `queue-rank` all read `queue rank`. `label` is the row's label without this, `project` its group,
 * `slug` whether the label is a slug Sheepfold chose (the worktree's name), so its hyphens are
 * spaces; a title or first message keeps its own (`2026-12-13`, a pasted link).
 */
export function rowName(s: Pick<Session, 'title' | 'source' | 'firstAsk'>, label: string, project: string, slug = false): RowName {
  const job = parseJobName(s.title);
  if (job) return { verb: VERBS.get(job.verb)!, label: spaced(job.topic) };
  // 🤖 only for another harness's run whose title and first ask are missing or boilerplate: either
  // one, when real, is the label and says what the run is for.
  const said = (t: string | null | undefined): boolean => Boolean(t) && !INJECTED_ASK.test(t!);
  const nameless = !said(s.title) && !said(s.firstAsk);
  const verb = s.source && s.source !== 'claude-code' && nameless ? UNNAMED : WINDOW;
  // The group above already says the project: `app: login` under app is `login`.
  const lead = `${project}:`.toLowerCase();
  const rest = label.toLowerCase().startsWith(lead) ? label.slice(lead.length).trim() : '';
  return { verb, label: rest || (slug ? spaced(label) : label) };
}

/** A slug as words; text that already has spaces stays as it is (its hyphens are its own). */
function spaced(text: string): string {
  return /\s/.test(text) ? text : text.split('-').filter(Boolean).join(' ') || text;
}

export type JobNames = 'auto' | 'on' | 'off';

/** `sheepfold.jobNames` as it applies: `auto` (and anything unreadable) follows Regatta's presence. */
export function readsJobNames(setting: unknown, regatta: boolean): boolean {
  return setting === 'on' || (setting !== 'off' && regatta);
}
