// Names read as a kind and a topic, and one row per branch (0.13.0).
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { UNNAMED, VERBS, WINDOW, parseJobName, readsJobNames, rowName } from '../jobs';
import { Session, childLayout, groupLayout, groupSessions, jobKey, lastActive, sessionDescription } from '../model';

const NOW = 1_700_000_000_000;
const MIN = 60_000;

function mk(id: string, over: Partial<Session> = {}): Session {
  return {
    source: 'claude-code', sessionId: id, machine: 'laptop', cwd: '/work/app', repo: 'github.com/example/app',
    branch: 'topic/login', model: 'claude-opus-5-5', effort: null, title: id, firstAsk: null, url: null, state: 'done',
    lastAt: NOW - 10 * MIN, lastTool: null, stale: false, background: null, outcome: null, turns: 3, parentId: null,
    startedAt: 0, meta: [], ...over,
  };
}

const group = (rows: Session[], over = {}) => groupSessions(rows, { now: NOW, hideDoneAfterHours: 24, groupByBranch: true, jobNames: true, ...over });
const top = (g: ReturnType<typeof group>[number]) => groupLayout(g).map((i) => (i.kind === 'session' ? i.session.sessionId : i.kind));
const under = (g: ReturnType<typeof group>[number], id: string) => childLayout(g, id).map((i) => (i.kind === 'session' ? i.session.sessionId : i.kind));

test('a name is a verb and a topic; a first message that opens with the name gives the name alone', () => {
  assert.deepEqual(parseJobName('build-queue-rank-s2'), { verb: 'build', topic: 'queue-rank-s2' });
  assert.deepEqual(parseJobName('fix-login Build the task in the brief'), { verb: 'fix', topic: 'login' });
  assert.deepEqual(parseJobName('build-bump-to-v1.2'), { verb: 'build', topic: 'bump-to-v1.2' }, "Regatta's names keep dots");
  for (const t of ['build the login page', 'login', 'prebuild-x', 'build-', '', null, 'fix-login: do it', 'see-https://x/y']) assert.equal(parseJobName(t), null, String(t));
});

test('one topic reads the same whatever started the session', () => {
  const name = (title: string | null, source = 'claude-code', label = title ?? '', slug = false, firstAsk: string | null = null) =>
    rowName({ title, source, firstAsk }, label, 'app', slug);
  assert.deepEqual(name('build-queue-rank'), { verb: VERBS.get('build'), label: 'queue rank' });
  assert.deepEqual(name('app: queue rank'), { verb: WINDOW, label: 'queue rank' });
  assert.deepEqual(name('# AGENTS.md instructions for /x', 'codex', 'queue-rank', true), { verb: UNNAMED, label: 'queue rank' });
  assert.deepEqual(name(null, 'antigravity', 'queue-rank', true), { verb: UNNAMED, label: 'queue rank' });
  assert.deepEqual(name('Refactor the parser', 'codex'), { verb: WINDOW, label: 'Refactor the parser' }, 'a titled run says what it is for');
  assert.equal(name(null, 'codex', 'Refactor the parser', false, 'Refactor the parser').verb, WINDOW, 'so does its first ask');
  assert.equal(name('2026-12-13').label, '2026-12-13', 'a title keeps its hyphens');
  assert.equal(name('https://github.com/a/b-c/pull/1').label, 'https://github.com/a/b-c/pull/1');
  assert.equal(name('other: queue rank').label, 'other: queue rank', 'another project is worth saying');
  assert.equal(name('app:').label, 'app:', 'never an empty label');
  assert.equal(name('Fix the sign-in page').label, 'Fix the sign-in page', 'a sentence keeps its hyphens');
});

test('every verb has its own emoji', () => {
  const icons = [...VERBS.values(), WINDOW, UNNAMED].map((v) => v.icon);
  assert.equal(new Set(icons).size, icons.length);
});

test('names are read with Regatta or when asked, never by default for anyone else', () => {
  assert.equal(readsJobNames('auto', false), false);
  assert.equal(readsJobNames('auto', true), true);
  assert.equal(readsJobNames('on', false), true);
  assert.equal(readsJobNames('off', true), false);
  assert.equal(readsJobNames(undefined, true), true);
});

test('a job is a project and a branch; shared branches and none are no job', () => {
  assert.equal(jobKey(mk('a')), jobKey(mk('b', { repo: 'https://github.com/example/app.git', machine: 'server' })));
  assert.notEqual(jobKey(mk('a')), jobKey(mk('b', { repo: 'github.com/example/other' })));
  for (const branch of ['main', 'master', 'HEAD', 'staging', 'next', 'release/1.2', '', null]) assert.equal(jobKey(mk('a', { branch })), null);
});

test('one branch is one row: what runs now leads, earlier runs and reviews fold under it', () => {
  const [g] = group([
    mk('build-login', { startedAt: NOW - 90 * MIN, lastAt: NOW - 60 * MIN }),
    mk('see-login', { source: 'codex', state: 'working', startedAt: NOW - 5 * MIN, lastAt: NOW }),
    mk('finish-login', { state: 'working', startedAt: NOW - 20 * MIN, lastAt: NOW - 2 * MIN }),
    mk('elsewhere', { branch: 'topic/other' }),
  ]);
  assert.deepEqual(top(g), ['finish-login', 'elsewhere'], 'the work, not the review of it');
  assert.deepEqual(under(g, 'finish-login'), ['see-login', 'build-login']);
  assert.equal(g.activeCount, 2, 'a folded row still counts');
});

test('a branch with nothing running shows its latest run, placed by its last activity', () => {
  const rows = [
    mk('build-login', { startedAt: NOW - 300 * MIN, lastAt: NOW - 200 * MIN }),
    mk('see-login', { startedAt: NOW - 100 * MIN, lastAt: NOW - 90 * MIN }),
    mk('elsewhere', { branch: 'topic/other', lastAt: NOW - 120 * MIN }),
  ];
  const [g] = group(rows);
  assert.deepEqual(top(g), ['build-login', 'elsewhere']);
  assert.equal(lastActive(rows[0], g.children.get('build-login')), NOW - 90 * MIN);
  assert.deepEqual(top(group(rows, { groupByBranch: false })[0]), ['see-login', 'elsewhere', 'build-login']);
});

test('an open window never folds under a run; an ended one does', () => {
  const [g] = group([
    mk('build-login', { state: 'working', lastAt: NOW }),
    mk('window', { title: 'app: login', state: 'idle' }),
    mk('old window', { title: 'app: login plan', state: 'done' }),
  ]);
  assert.deepEqual(top(g), ['build-login', 'window']);
  assert.deepEqual(under(g, 'build-login'), ['old window']);
});

test('a session someone started stays under who started it, even on a branch of its own', () => {
  const rows = [
    mk('lead', { branch: 'main', state: 'idle' }),
    mk('build-login', { state: 'working' }),
    mk('see-login', { state: 'done' }),
  ];
  const parentOf = (s: Session) => (s.sessionId === 'build-login' ? 'lead' : null);
  const [g] = group(rows, { parentOf });
  assert.deepEqual(under(g, 'lead'), ['build-login']);
  assert.equal(g.sessions.length, 3, 'no row is lost');
});

test('without job names no title folds a window, and nothing ranks by its verb', () => {
  const rows = [
    mk('fix-login', { state: 'idle', startedAt: NOW - 60 * MIN }),
    mk('Add the badge', { state: 'idle', startedAt: NOW - 5 * MIN }),
    mk('see-login', { source: 'codex', state: 'idle', startedAt: NOW - 1 * MIN }),
    mk('ended', { state: 'done', startedAt: NOW - 2 * MIN }),
  ];
  const [g] = group(rows, { jobNames: false });
  assert.deepEqual(new Set(top(g)), new Set(['fix-login', 'Add the badge', 'see-login']), 'open windows of any agent stay rows');
  const [d] = group(rows, { jobNames: false, isDispatched: (s: Session) => s.sessionId === 'fix-login' });
  assert.ok(under(d, 'see-login').includes('fix-login'), 'a run a tool started folds');
});

test('a session that needs you leads its branch over one that works', () => {
  const [g] = group([
    mk('build-login', { state: 'needs_you', startedAt: NOW - 60 * MIN, lastAt: NOW - 30 * MIN }),
    mk('finish-login', { state: 'working', startedAt: NOW - 5 * MIN, lastAt: NOW }),
  ]);
  assert.deepEqual(top(g), ['build-login']);
  assert.deepEqual(under(g, 'build-login'), ['finish-login']);
});

test('how a row ended shows only beside its own time', () => {
  const s = mk('build-login', { outcome: 'lost', lastAt: NOW - 120 * MIN });
  assert.match(sessionDescription(s, NOW, true), /^✕ /);
  assert.doesNotMatch(sessionDescription(s, NOW, true, undefined, null, 'none', (m) => m, NOW - 5 * MIN), /✕/);
});
