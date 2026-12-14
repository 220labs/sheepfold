// What the spacesheep view shows, as plain data: the extension builds it, `media/view.js` draws
// it. Never imports `vscode`, so the tree's shape is tested without an editor.
//
// The view is a webview rather than a TreeView for two things a tree cannot do (measured on VS
// Code 1.142, 2026-11-04): hold an input above its rows (a separate view above it takes 148 px,
// since a pane's body is at least 120), and show a hover across the whole row (a tree's hover
// stops at the label: the indent, the twistie and the row's end show none).

import { REGATTA_LISTED } from './regattaLink';
import type { Failure } from './connection';
import { parseJobName, type Verb } from './jobs';
import type { Gait, Glyph } from './marks';
import { childLayout, dispatchedLayout, Group, groupLayout, isActive, LayoutItem, moreLabel, Session } from './model';

export interface ViewHover {
  title: string;
  fields: ReadonlyArray<readonly [string, string]>;
  /** Sentences under the fields: a note from helm, what a click does. */
  lines: string[];
}

export interface ViewIcon {
  light: string;
  dark: string;
}

/** One row and what hangs under it. */
export interface ViewNode {
  /** Stable across refreshes; a row with children carries its wanted state, as the tree's ids did. */
  id: string;
  kind: 'group' | 'session' | 'dispatched' | 'more';
  label: string;
  /** What the session is for, as one emoji before the label (src/jobs.ts); `words` is its accessible name and the hover's Kind. */
  verb?: Verb;
  description: string;
  /** Drawn before the description: the model's tier and the session's effort. */
  glyph?: Glyph;
  /** The opacity a resting row's mark is drawn at, which its glyph follows. */
  rest?: string;
  icon: ViewIcon | null;
  /** How a working session's mark moves; absent on a mark at rest. */
  gait?: Gait;
  hover: ViewHover | null;
  children: ViewNode[];
  /** Whether it starts open; the webview remembers what the user changed, by `id`. */
  open: boolean;
  /** A session's id, for opening it. */
  sessionId?: string;
  /** A "more" row's scope, for lifting its cap. */
  scope?: string;
  /** `data-vscode-context` for the row's right-click menu. */
  context?: Record<string, string | boolean>;
  /** Which field a search found this row by; absent when the label says it. */
  matched?: string;
}

/** What the extension knows about one session row. */
export type RowParts = Pick<ViewNode, 'label' | 'verb' | 'description' | 'glyph' | 'rest' | 'icon' | 'gait' | 'hover' | 'context'>;

export interface BuildOptions {
  row: (s: Session, g: Group, children: readonly Session[]) => RowParts;
  /** While searching: session id → the field that matched. Everything found is shown open. */
  matched?: ReadonlyMap<string, string>;
}

export function buildNodes(groups: readonly Group[], o: BuildOptions): ViewNode[] {
  const searching = o.matched !== undefined;

  const session = (s: Session, g: Group): ViewNode => {
    const kids = (childLayout(g, s.sessionId) as Array<LayoutItem & { kind: 'session' }>).map((k) => session(k.session, g));
    const open = searching || (g.children.get(s.sessionId) ?? []).some(isActive);
    const field = o.matched?.get(s.sessionId);
    const parts = o.row(s, g, g.children.get(s.sessionId) ?? []);
    // A title the row replaced (boilerplate, shown as its worktree's name) is a field it does not show;
    // a job name drawn as its emoji and topic is shown.
    // Its project's prefix is dropped as rowName drops it: `app: jobs view` under app reads `jobs view`.
    const t = s.title?.trim() ?? '';
    const lead = `${g.key}:`.toLowerCase();
    const bare = t.toLowerCase().startsWith(lead) ? t.slice(lead.length).trim() : t;
    const titleShown = !t || parts.label.includes(bare) || (parts.verb !== undefined && parseJobName(t) !== null);
    return {
      ...parts,
      id: kids.length ? `session:${s.sessionId}:${open ? 'open' : 'shut'}` : `session:${s.sessionId}`,
      kind: 'session',
      children: kids,
      open,
      sessionId: s.sessionId,
      ...(field && (field !== 'Title' || !titleShown) ? { matched: field } : {}),
    };
  };

  const items = (layout: LayoutItem[], g: Group): ViewNode[] =>
    layout.map((item): ViewNode => {
      if (item.kind === 'session') return session(item.session, g);
      if (item.kind === 'more') {
        return { ...bare(`more:${item.scope}`, 'more', moreLabel(item.more)), scope: item.scope };
      }
      const open = searching || item.expanded;
      return {
        ...bare(`dispatched:${g.key}:${open ? 'open' : 'shut'}`, 'dispatched', `dispatched (${item.count})`),
        open,
        hover: { title: 'Non-interactive sessions', fields: [], lines: ['Started by another tool rather than typed into.'] },
        children: items(dispatchedLayout(g), g),
      };
    });

  return groups.map((g): ViewNode => ({
    ...bare(`group:${g.key}`, 'group', g.key),
    description: g.description,
    open: searching || !g.collapsed,
    children: items(groupLayout(g), g),
  }));
}

function bare(id: string, kind: ViewNode['kind'], label: string): ViewNode {
  return { id, kind, label, description: '', icon: null, hover: null, children: [], open: false };
}

export type WelcomeAction = 'addSpacesheep' | 'addRegatta' | 'openCliSetting' | 'openSettings' | 'refresh';

export interface Welcome {
  /** The big line under the logo. */
  title: string;
  text: string[];
  /** The CLI's own words, small, for whoever has to fix it. */
  detail?: string;
  actions: ReadonlyArray<{ label: string; action: WelcomeAction }>;
}

/** The error screen: only ever seen with no rows to keep, as a failure leaves any list in place. */
function errorScreen(failure: Failure | null | undefined): Welcome {
  const retry = { label: 'Try again', action: 'refresh' } as const;
  const detail = failure?.reason;
  switch (failure?.kind) {
    case 'network':
      return {
        title: 'The fold is out of earshot',
        text: ["Can't reach spacesheep right now. Sheepfold keeps trying, and your sessions come back on their own."],
        detail,
        actions: [retry],
      };
    case 'auth':
      return {
        title: 'The gate is shut',
        text: ['The spacesheep CLI is not signed in. Run spacesheep login in a terminal, then try again.'],
        actions: [retry],
      };
    default:
      return {
        title: 'Could not count the sheep',
        text: ['The spacesheep CLI failed. Sheepfold keeps trying.'],
        detail,
        actions: [retry, { label: 'Open settings', action: 'openSettings' }],
      };
  }
}

/**
 * What the view says instead of rows. Null when there are rows to show (or none yet).
 * @param listed whether Regatta's store listing exists (REGATTA_LISTED); a parameter so both forms are tested.
 */
export function welcomeFor(
  status: 'loading' | 'missing' | 'error' | 'empty' | 'ok',
  failure?: Failure | null,
  listed: boolean = REGATTA_LISTED,
): Welcome | null {
  switch (status) {
    case 'missing':
      return {
        title: 'No spacesheep here',
        text: [
          `Sheepfold shows your coding-agent sessions from spacesheep${listed ? "; the Regatta extension adds helm's board beside them" : ''}. The spacesheep CLI was not found on this machine.`,
          "Installed already? VS Code may not see your shell's PATH: set sheepfold.cli to its full path.",
        ],
        actions: [
          { label: 'Get spacesheep', action: 'addSpacesheep' },
          ...(listed ? [{ label: 'Get Regatta', action: 'addRegatta' } as const] : []),
          { label: 'Open setting', action: 'openCliSetting' },
        ],
      };
    case 'empty':
      return {
        title: 'The fold is empty',
        text: ['No recent sessions. They wander in once the spacesheep CLI is signed in with session reporting on.'],
        actions: [{ label: 'Refresh', action: 'refresh' }],
      };
    case 'error':
      return errorScreen(failure);
    default:
      return null;
  }
}
