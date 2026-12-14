import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { classify, clickHint, ClassifyContext, excludeEmpty, groupSessions, openHint, parseSessions, searchFields, Session, sessionLabel, tooltipFields } from '../model';
import { findMatch, parseQuery } from '../search';
import { buildNodes, RowParts, ViewNode, welcomeFor } from '../view';

const NOW = 1_700_000_000_000;

function mk(id: string, over: Partial<Session> = {}): Session {
  return {
    source: 'claude-code', sessionId: id, machine: 'laptop', cwd: '/work/app', repo: 'github.com/example/app',
    branch: 'main', model: 'claude-opus-5-5', effort: null, title: id, firstAsk: null, url: null, state: 'idle',
    lastAt: NOW - 60_000, lastTool: null, stale: false, background: null, outcome: null, turns: 3, parentId: null, startedAt: 0, meta: [], ...over,
  };
}

const row = (s: Session): RowParts => ({ label: s.title ?? '', description: '', icon: null, hover: null });
const opts = { now: NOW, hideDoneAfterHours: 0 };
const flat = (nodes: ViewNode[]): string[] => nodes.flatMap((n) => [n.id, ...flat(n.children)]);

test('a group with nothing active starts shut; one with something active, open', () => {
  const nodes = buildNodes(
    groupSessions([mk('a'), mk('b', { repo: 'github.com/example/api', state: 'working' })], opts),
    { row },
  );
  assert.deepEqual(nodes.map((n) => [n.label, n.open]), [['api', true], ['app', false]]);
  assert.equal(nodes[0].children[0].sessionId, 'b');
});

test('a row holds the sessions it started, and its id says the state it wants', () => {
  const groups = groupSessions([mk('a'), mk('b', { parentId: 'a', state: 'working' })], { ...opts, parentOf: (s) => s.parentId });
  const parent = buildNodes(groups, { row })[0].children[0];
  assert.equal(parent.id, 'session:a:open');
  assert.equal(parent.children[0].id, 'session:b');
});

test('the dispatched node and the "more" row keep their places', () => {
  const old = { lastAt: NOW - 2 * 60 * 60_000 }; // past the hour a recent idle row is never folded
  const groups = groupSessions([mk('a', old), mk('b', old), mk('c', old), mk('d', { ...old, title: 'run' })], {
    ...opts,
    inactivePerGroup: 1,
    isDispatched: (s) => s.sessionId === 'd',
  });
  const kids = buildNodes(groups, { row })[0].children;
  assert.deepEqual(kids.map((k) => k.kind), ['dispatched', 'session', 'more']);
  assert.equal(kids[0].children[0].sessionId, 'd');
  assert.equal(kids[2].scope, 'app');
});

test('while searching everything found is open, and a row says which field found it', () => {
  const groups = groupSessions([mk('a'), mk('b', { parentId: 'a' }), mk('c', { title: 'by title' })], {
    ...opts,
    parentOf: (s) => s.parentId,
    isDispatched: (s) => s.sessionId === 'c',
  });
  const nodes = buildNodes(groups, { row, matched: new Map([['a', 'Branch'], ['b', 'Session'], ['c', 'Title']]) });
  assert.equal(nodes[0].open, true);
  const [dispatched, parent] = nodes[0].children;
  assert.equal(dispatched.open, true);
  assert.equal(dispatched.children[0].matched, undefined, 'the title is on the row already');
  const renamed = buildNodes(groupSessions([mk('e', { title: '# AGENTS.md instructions' })], opts), {
    row: (s) => ({ ...row(s), label: 'retry-review' }),
    matched: new Map([['e', 'Title']]),
  });
  assert.equal(renamed[0].children[0].matched, 'Title', 'a title the row replaced is a field it does not show');
  const kinded = (title: string, label: string) =>
    buildNodes(groupSessions([mk('k', { title })], opts), {
      row: (s) => ({ ...row(s), label, verb: { icon: '🤖', words: 'agent run' } }),
      matched: new Map([['k', 'Title']]),
    })[0].children[0].matched;
  assert.equal(kinded('# AGENTS.md instructions', 'retry review'), 'Title', 'an emoji does not show a title it replaced');
  assert.equal(kinded('build-retry-review', 'retry review'), undefined, 'a job name is shown as its emoji and topic');
  assert.equal(kinded('app: retry review', 'retry review'), undefined, 'a title shown without its project prefix is shown');
  assert.equal(parent.open, true);
  assert.equal(parent.matched, 'Branch');
  assert.deepEqual(flat(nodes).filter((id) => id.startsWith('session')), ['session:c', 'session:a:open', 'session:b']);
});

test('a found child whose parent was not found stands alone', () => {
  const all = [mk('a'), mk('b', { parentId: 'a' })];
  const groups = groupSessions(all, { ...opts, parentOf: (s) => s.parentId, exclude: (s) => s.sessionId !== 'b' });
  assert.deepEqual(flat(buildNodes(groups, { row, matched: new Map([['b', 'Branch']]) })), ['group:app', 'session:b']);
});

test('every field the CLI sends is kept, a new one included', () => {
  const [s] = parseSessions(
    JSON.stringify({
      next_offset: 100,
      sessions: [{
        session_id: 'a', state: 'idle', title: 'T', account: 'acct-1', agent_version: '2.1.0', brand_new: 'hello', hidden: null,
        attended: true, active_tools: ['Bash', 'Edit'], seen_at: 5, started_at: 7,
        digest: JSON.stringify({ emoji: '🧭', about: 'Footer links', last: 'Asked', prs: [12, 13], turns: 4, at: 9, transcript_hash: 'h' }),
      }],
    }),
  ).sessions;
  assert.deepEqual(new Map(s.meta), new Map([
    ['About', 'Footer links'], ['Last', 'Asked'], ['PRs', '12, 13'], ['Account', 'acct-1'], ['Agent version', '2.1.0'],
    ['Brand new', 'hello'], ['Attended', 'yes'], ['Active tools', 'Bash, Edit'],
  ]));
  assert.equal(s.startedAt, 7);
});

test('a digest that is not JSON is still text to find', () => {
  const [s] = parseSessions(JSON.stringify({ sessions: [{ session_id: 'a', digest: 'plain words' }] })).sessions;
  assert.deepEqual(s.meta, [['Digest', 'plain words']]);
});

test('the list says when the CLI has more than it sent', () => {
  assert.equal(parseSessions(JSON.stringify({ sessions: [], next_offset: 100 })).more, true);
  assert.equal(parseSessions(JSON.stringify({ sessions: [], next_offset: null })).more, false);
});

test("a Gemini id's level is the row's effort, unless the CLI says one", () => {
  const one = (r: object) => parseSessions(JSON.stringify({ sessions: [{ session_id: 'a', ...r }] })).sessions[0].effort;
  assert.equal(one({ model: 'gemini-4-argon-medium' }), 'medium');
  assert.equal(one({ model: 'gemini-4-argon-medium', effort: 'high' }), 'high');
  assert.equal(one({ model: 'gpt-6-astra' }), null);
});

test('the hover names the id, and everything search can find', () => {
  const s = mk('abc', { firstAsk: 'do it', url: 'https://example.com/s', startedAt: NOW - 3 * 60_000, meta: [['About', 'x']] });
  const fields = new Map(tooltipFields(s, null, NOW));
  assert.equal(fields.get('Session'), 'abc');
  assert.equal(fields.get('Repo'), 'github.com/example/app');
  assert.equal(fields.get('First ask'), 'do it');
  assert.equal(fields.get('URL'), 'https://example.com/s');
  assert.equal(fields.get('About'), 'x');
  assert.equal(fields.get('Started'), '3m');
});

test('a pattern can anchor on the raw model id, and a query reaches the label', () => {
  const s = mk('abc', { model: 'gemini-4-argon-high', title: null, firstAsk: null });
  const fields = searchFields(s, 'from the transcript');
  assert.equal(findMatch(parseQuery('/^gemini-4.*high$/'), fields), 'Model');
  assert.equal(findMatch(parseQuery('transcript'), fields), 'Title');
});

const CTX: ClassifyContext = {
  local: false,
  folders: [],
  home: '/h',
  transcript: () => ({ found: false, hasUser: false, firstUser: null }),
  dirExists: () => false,
};
// A headless Codex run as the CLI reports it while it works.
const RUN: Partial<Session> = { source: 'codex', model: 'gpt-6.1-sol', title: null, turns: 0, state: 'working', lastTool: 'Bash', cwd: '/work/app/.claude/worktrees/retry-budget' };

test('a headless run that reports no turns and no title is not empty', () => {
  assert.equal(classify(mk('a', RUN), CTX).kind, 'remote');
  assert.equal(classify(mk('a', { ...RUN, lastTool: null }), CTX).kind, 'remote', 'working says it ran');
  assert.equal(classify(mk('a', { ...RUN, stale: true }), CTX).kind, 'remote', 'gone quiet, it still ran');
  assert.equal(classify(mk('a', { ...RUN, state: 'idle', lastTool: 'Bash' }), CTX).kind, 'remote');
  const shown = groupSessions([mk('a', RUN)], { ...opts, exclude: excludeEmpty(new Map([['a', classify(mk('a', RUN), CTX)]]), false) });
  assert.equal(shown.length, 1, 'and the list keeps it');
});

test('a session that never did anything is still empty', () => {
  assert.equal(classify(mk('a', { title: null, turns: 0, state: 'done' }), CTX).kind, 'empty');
  assert.equal(classify(mk('a', { title: null, turns: 0, state: 'idle' }), { ...CTX, local: true }).kind, 'empty');
  assert.equal(classify(mk('a', { title: null, turns: 0, state: 'working' }), CTX).kind, 'empty', 'a Claude Code window never prompted');
  assert.equal(classify(mk('a', { ...RUN, state: 'done', lastTool: null }), CTX).kind, 'empty', 'a Codex row with nothing to show');
});

test('another agent on this machine: no missing transcript, and a click goes to spacesheep', () => {
  const c = classify(mk('a', RUN), { ...CTX, local: true });
  assert.equal(c.kind, 'otherAgent');
  assert.equal(openHint(c, mk('a', RUN)), '');
  assert.equal(clickHint(c, mk('a', RUN), false), 'Click: show on spacesheep (Claude Code cannot open a codex session).');
  assert.equal(classify(mk('a'), { ...CTX, local: true }).kind, 'noTranscript', "Claude Code's own rows are as before");
});

test('a remote Codex row offers no SSH resume: Claude Code would open it blank', () => {
  const c = classify(mk('a', RUN), CTX);
  assert.equal(clickHint(c, mk('a', RUN), true), 'Click: show on spacesheep.');
  assert.match(clickHint(classify(mk('a'), CTX), mk('a'), true), /over SSH/);
});

test('a row is named for what it says, then its worktree, then its id', () => {
  const boiler = '# AGENTS.md instructions for /work/app';
  assert.equal(sessionLabel(mk('abcdefghij', RUN)), 'retry-budget');
  assert.equal(sessionLabel(mk('abcdefghij', { ...RUN, title: boiler, firstAsk: boiler })), 'retry-budget');
  assert.equal(sessionLabel(mk('abcdefghij', { ...RUN, title: boiler, firstAsk: 'fix the retry' })), 'fix the retry');
  assert.equal(sessionLabel(mk('abcdefghij', { title: null, cwd: '/tmp/x' })), 'abcdefgh');
  assert.equal(sessionLabel(mk('abcdefghij', { title: 'Mine', cwd: '/work/.claude/worktrees/w' })), 'Mine');
});

test('the card covers about ten rows, so it never takes the pointer from them', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'media', 'view.css'), 'utf8');
  assert.match(/\.hover \{[^}]*\}/.exec(css)?.[0] ?? '', /pointer-events: none/);
});

test('the view says what is wrong instead of rows', () => {
  assert.equal(welcomeFor('ok'), null);
  assert.equal(welcomeFor('loading'), null);
  assert.ok(welcomeFor('missing')?.actions.some((a) => a.action === 'addSpacesheep'));
  assert.ok(welcomeFor('empty')?.actions.some((a) => a.action === 'refresh'));
  assert.ok(welcomeFor('error')?.actions.some((a) => a.action === 'openSettings'));
});
