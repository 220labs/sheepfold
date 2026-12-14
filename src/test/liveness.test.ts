// Waiting, outcomes and this machine's processes (0.12.1): what the CLI's fields mean together,
// and how Claude Code's own registry corrects what spacesheep last heard.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { processStarts, readLiveSessions } from '../local';
import {
  LOST_GRACE_MS,
  QUIET_MAX_MS,
  WAITING_MAX_MS,
  LiveSession,
  Session,
  applyLiveness,
  buildBucket,
  groupSessions,
  isActive,
  newLivenessMemory,
  nudgeFor,
  parseSessions,
  countLine,
  sessionDescription,
  stateMap,
  stateWords,
} from '../model';

const NOW = 1_700_000_000_000;
const MIN = 60_000;

function mk(id: string, over: Partial<Session> = {}): Session {
  return {
    source: 'claude-code', sessionId: id, machine: 'laptop', cwd: '/work/app', repo: 'github.com/example/app',
    branch: 'main', model: 'claude-opus-5-5', effort: null, title: id, firstAsk: null, url: null, state: 'idle',
    lastAt: NOW - 10 * MIN, lastTool: null, stale: false, background: null, outcome: null, turns: 3, parentId: null,
    startedAt: 0, meta: [], ...over,
  };
}

const REG = '/reg/a';
const reg = (entries: Array<[string, LiveSession['status']]>, registries: string[] = [REG]) => ({
  sessions: new Map(entries.map(([id, status]) => [id, { status, registry: REG }] as [string, LiveSession])),
  registries: new Set(registries),
});

const list = (rows: Array<Record<string, unknown>>) => JSON.stringify({ sessions: rows, now: NOW });

test('an idle session with background tasks is waiting, and waiting is active', () => {
  const { sessions } = parseSessions(
    list([
      { session_id: 'w', state: 'idle', background: 2, last_at: NOW },
      { session_id: 'i', state: 'idle', background: 0, last_at: NOW },
      { session_id: 'n', state: 'idle', last_at: NOW },
    ]),
  );
  assert.deepEqual(sessions.map((s) => s.state), ['waiting', 'idle', 'idle']);
  assert.equal(isActive(sessions[0]), true);
  assert.equal(stateWords(sessions[0]), 'waiting on 2 background tasks');
});

test('waiting lapses to idle after WAITING_MAX_MS without a word: a dead machine never says another', () => {
  const { sessions } = parseSessions(
    list([
      { session_id: 'fresh', state: 'idle', background: 1, last_at: NOW - WAITING_MAX_MS + MIN },
      { session_id: 'old', state: 'idle', background: 1, last_at: NOW - WAITING_MAX_MS - MIN },
    ]),
  );
  assert.deepEqual(sessions.map((s) => s.state), ['waiting', 'idle']);
});

test("a stale row whose process Claude Code says waits on the person reads needs you", () => {
  const memory = newLivenessMemory();
  const out = applyLiveness([mk('d', { state: 'working', stale: true })], reg([['d', 'waiting']]), () => true, NOW, memory);
  assert.deepEqual([out[0].state, out[0].stale], ['needs_you', false]);
});

test("a finished session takes its digest's verdict as its outcome; no digest, no verdict", () => {
  const { sessions } = parseSessions(
    list([
      { session_id: 'a', state: 'done', digest: JSON.stringify({ done: true }), last_at: NOW },
      { session_id: 'b', state: 'done', digest: JSON.stringify({ done: false }), last_at: NOW },
      { session_id: 'c', state: 'done', digest: 'not json', last_at: NOW },
      { session_id: 'd', state: 'done', last_at: NOW },
      { session_id: 'e', state: 'idle', digest: JSON.stringify({ done: true }), last_at: NOW },
    ]),
  );
  assert.deepEqual(sessions.map((s) => s.outcome), ['finished', 'unfinished', null, null, null]);
  assert.equal(sessionDescription(sessions[0], NOW, true), '✓ now');
  assert.equal(sessionDescription(sessions[3], NOW, true), 'now');
});

test('liveness: a row seen live whose process is gone ended without a word; a stale one takes its status', () => {
  const rows = [
    mk('gone', { state: 'idle' }),
    mk('gone-working', { state: 'working', stale: true }),
    mk('fresh', { state: 'working', lastAt: NOW - LOST_GRACE_MS / 2 }),
    mk('quiet', { state: 'working', stale: true }),
    mk('long-tool', { state: 'working', stale: true }),
    mk('never-seen', { state: 'working', stale: true }),
    mk('remote', { state: 'idle', machine: 'desk' }),
    mk('codex', { state: 'idle', source: 'codex' }),
    mk('ended', { state: 'done', outcome: 'finished' }),
  ];
  const memory = newLivenessMemory();
  const here = (s: Session) => s.machine === 'laptop';
  // First refresh: every one but never-seen runs.
  applyLiveness(rows, reg([['gone', 'idle'], ['gone-working', 'busy'], ['fresh', 'busy'], ['quiet', 'idle'], ['long-tool', 'busy'], ['remote', 'idle']]), here, NOW, memory);
  const out = applyLiveness(rows, reg([['quiet', 'idle'], ['long-tool', 'busy']]), here, NOW, memory);
  const by = new Map(out.map((s) => [s.sessionId, s]));
  assert.deepEqual([by.get('gone')!.state, by.get('gone')!.outcome], ['done', 'lost']);
  assert.deepEqual([by.get('gone-working')!.state, by.get('gone-working')!.outcome], ['done', 'lost']);
  assert.equal(by.get('fresh')!.state, 'working', 'inside the grace a missing process is not judged yet');
  assert.deepEqual([by.get('quiet')!.state, by.get('quiet')!.stale], ['idle', false]);
  assert.deepEqual([by.get('long-tool')!.state, by.get('long-tool')!.stale], ['working', false]);
  assert.deepEqual([by.get('never-seen')!.state, by.get('never-seen')!.outcome], ['working', null], 'absence alone proves nothing: it may be registered in a folder not read');
  assert.equal(by.get('remote')!.state, 'idle', "another machine's row is not ours to judge");
  assert.equal(by.get('codex')!.state, 'idle', 'a harness that does not register is left alone');
  assert.equal(by.get('ended')!.outcome, 'finished');
  assert.match(stateWords(by.get('gone')!), /^done · .*process is gone/, 'the state word first, so a search for done finds it');
});

test('liveness: a session is judged only against the registry it was seen in, read this time', () => {
  const memory = newLivenessMemory();
  const rows = [mk('x')];
  applyLiveness(rows, reg([['x', 'idle']]), () => true, NOW, memory);
  // The folder list moved (another CLAUDE_CONFIG_DIR) or that folder failed to read: x's registry was not read.
  assert.equal(applyLiveness(rows, reg([], ['/reg/b']), () => true, NOW, memory)[0].outcome, null);
  assert.equal(applyLiveness(rows, reg([], [REG]), () => true, NOW, memory)[0].outcome, 'lost');
});

test('liveness: a lost verdict sticks when the registry empties or cannot be read, until the session is heard from', () => {
  const memory = newLivenessMemory();
  const here = () => true;
  const rows = [mk('x', { state: 'needs_you' }), mk('y')];
  applyLiveness(rows, reg([['x', 'idle'], ['y', 'idle']]), here, NOW, memory);
  // x's process ends while y runs.
  assert.equal(applyLiveness(rows, reg([['y', 'idle']]), here, NOW, memory)[0].outcome, 'lost');
  // y's ends too: the registry is empty, and both are lost.
  assert.deepEqual(applyLiveness(rows, reg([]), here, NOW, memory).map((s) => s.outcome), ['lost', 'lost']);
  // Nothing could be read: the verdicts stand, so no needs-you comes back to nudge.
  const unread = applyLiveness(rows, null, here, NOW, memory);
  assert.deepEqual(unread.map((s) => s.state), ['done', 'done']);
  assert.equal(nudgeFor(stateMap(unread), unread), null);
  // A late event from a killed process (D1-A): its registry was read and lacks it, so it stays lost
  // at once, with no grace, and a late needs-you raises no nudge.
  const back = [mk('x', { state: 'needs_you', lastAt: NOW + MIN }), mk('y')];
  const late = applyLiveness(back, reg([]), here, NOW + MIN + 5_000, memory);
  assert.deepEqual(late.map((s) => s.outcome), ['lost', 'lost']);
  assert.equal(nudgeFor(stateMap(unread), late), null);
  // Heard from while nothing could be read: spacesheep's word, and judged again once read.
  const later = [mk('x', { state: 'working', lastAt: NOW + 2 * MIN }), mk('y')];
  assert.equal(applyLiveness(later, null, here, NOW + 3 * MIN, memory)[0].state, 'working');
  assert.equal(applyLiveness(later, reg([]), here, NOW + 10 * MIN, memory)[0].outcome, 'lost');
  // Resumed for real: seen live, so spacesheep's state again, however late.
  const resumed = [mk('x', { state: 'working', lastAt: NOW + 20 * MIN }), mk('y')];
  assert.deepEqual(applyLiveness(resumed, reg([['x', 'busy']]), here, NOW + 30 * MIN, memory).map((s) => s.state), ['working', 'done']);
});

test('liveness: nothing read and nothing learnt changes nothing', () => {
  const rows = [mk('a'), mk('b', { state: 'working', stale: true })];
  assert.equal(applyLiveness(rows, null, () => true, NOW, newLivenessMemory()), rows);
  assert.deepEqual(applyLiveness(rows, reg([]), () => true, NOW, newLivenessMemory()), rows);
});

test("the CLI's own state is never waiting: waiting is derived, and a stale row's words say stale", () => {
  const { sessions } = parseSessions(list([{ session_id: 'w', state: 'waiting', last_at: NOW }]));
  assert.equal(sessions[0].state, 'idle');
  const stale = stateWords(mk('s', { state: 'waiting', background: 2, stale: true }));
  assert.match(stale, /\(stale\)$/);
  assert.doesNotMatch(stale, /background/);
});

test('a lost session does not nudge as finished; a waiting one that ends does', () => {
  const before = stateMap([mk('a', { state: 'waiting' }), mk('b', { state: 'working' })]);
  const nudge = nudgeFor(before, [mk('a', { state: 'done', outcome: 'finished' }), mk('b', { state: 'done', outcome: 'lost' })]);
  assert.deepEqual(nudge?.sessions.map((s) => s.sessionId), ['a']);
});

test('rows active in the last hour stay above the fold, whatever the cap, ended ones too; older ones fold', () => {
  const rows = [
    mk('i1', { lastAt: NOW - 5 * MIN }),
    mk('i2', { lastAt: NOW - 20 * MIN }),
    mk('i3', { lastAt: NOW - 40 * MIN }),
    mk('i4', { lastAt: NOW - 55 * MIN }),
    mk('old', { lastAt: NOW - 5 * 60 * MIN }),
    mk('d1', { state: 'done', lastAt: NOW - MIN }),
  ];
  const b = buildBucket(rows, 3, { now: NOW });
  assert.deepEqual(b.inactive.map((s) => s.sessionId), ['d1', 'i1', 'i2', 'i3', 'i4']);
  assert.equal(b.hidden, 1);
  assert.deepEqual(buildBucket(rows, 3).inactive.length, 3, 'without a clock, the plain cap');
  // Through groupSessions, which passes its clock.
  const [g] = groupSessions(rows, { now: NOW, hideDoneAfterHours: 24, inactivePerGroup: 3 });
  assert.deepEqual(g.interactive.inactive.map((s) => s.sessionId), ['d1', 'i1', 'i2', 'i3', 'i4']);
});

test('the count line counts a session waiting on its own work as work', () => {
  const groups = groupSessions([mk('w', { state: 'working' }), mk('x', { state: 'waiting', background: 1 })], { now: NOW, hideDoneAfterHours: 24 });
  assert.equal(countLine(groups), '2 work');
});

test('readLiveSessions: running processes only, one read per shared folder, a parked window counted as running', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sheepfold-live-'));
  try {
    const a = path.join(root, 'a');
    const regDir = path.join(a, 'sessions');
    fs.mkdirSync(regDir, { recursive: true });
    const start = 'Fri Nov 27 01:23:28 2026';
    const put = (pid: number, over: Record<string, unknown>) =>
      fs.writeFileSync(path.join(regDir, `${pid}.json`), JSON.stringify({ pid, status: 'busy', startedAt: NOW, procStart: start, ...over }));
    put(100, { sessionId: 's-live' });
    put(200, { sessionId: 's-dead', status: 'idle' });
    put(400, { sessionId: 's-before-boot-proven', startedAt: NOW - 60 * MIN });
    put(500, { sessionId: 's-parked', parkedJobId: 'j1' });
    put(800, { sessionId: 's-before-boot', startedAt: NOW - 60 * MIN, procStart: undefined });
    put(600, { sessionId: 's-pid-reused' });
    put(700, { sessionId: 's-no-procstart', procStart: undefined, status: 'idle' });
    fs.writeFileSync(path.join(regDir, '300.key'), 'not a session');
    // A second config folder sharing the same registry, as a link (a junction on Windows).
    const b = path.join(root, 'b');
    fs.mkdirSync(b);
    fs.symlinkSync(regDir, path.join(b, 'sessions'), 'junction');
    const reads: number[] = [];
    const alive = (pid: number) => {
      reads.push(pid);
      return pid !== 200;
    };
    const starts = () => new Map([[100, start], [400, start], [500, start], [600, 'Thu Nov 26 09:00:00 2026']]);
    const bootAt = NOW - 10 * MIN;
    const live = readLiveSessions([a, b, path.join(root, 'missing')], alive, bootAt, starts);
    const real = fs.realpathSync(regDir);
    assert.deepEqual([...live!.sessions.entries()], [
      ['s-live', { status: 'busy', registry: real }],
      // Its procStart matched: a clock that stepped (a VM resumed) does not make it a leftover.
      ['s-before-boot-proven', { status: 'busy', registry: real }],
      // Parked: its own process runs the work in the background, status unknown.
      ['s-parked', { status: null, registry: real }],
      ['s-no-procstart', { status: 'idle', registry: real }],
    ], 'dead, from before boot with nothing to prove it, or its pid now another process: not running');
    assert.deepEqual([...live!.registries], [real], 'the shared folder is read once');
    assert.deepEqual(reads.sort(), [100, 200, 400, 500, 600, 700, 800]);
    assert.deepEqual(readLiveSessions([a], () => false, bootAt, starts)!.sessions, new Map(), 'read, and no process running');
    assert.equal(readLiveSessions([path.join(root, 'missing')]), null, 'nothing read says nothing');
    fs.writeFileSync(path.join(regDir, '300.json'), '{ half-written');
    assert.equal(readLiveSessions([a], alive, bootAt, starts), null, 'a file mid-update makes the whole read say nothing');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("processStarts reads a pid's start in procStart's own shape (UTC, ps -o lstart)", { skip: process.platform === 'win32' }, () => {
  const starts = processStarts([process.pid]);
  assert.match(starts!.get(process.pid)!, /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/);
  assert.deepEqual(processStarts([]), new Map());
  // ps localizes lstart; Claude Code writes procStart under LC_ALL=C, and so must the read.
  const was = process.env.LC_ALL;
  process.env.LC_ALL = 'de_DE.UTF-8';
  try {
    assert.match(processStarts([process.pid])!.get(process.pid)!, /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} /);
  } finally {
    if (was === undefined) delete process.env.LC_ALL;
    else process.env.LC_ALL = was;
  }
  // A ps that printed no process says nothing, rather than "none of them runs".
  assert.equal(processStarts([2 ** 22 + 12345]), null);
});

test('a working session not heard from for a while is quiet, still active; past QUIET_MAX_MS it is idle', () => {
  const { sessions } = parseSessions(
    list([
      { session_id: 'long-command', state: 'working', stale: true, last_at: NOW - 40 * MIN },
      { session_id: 'gone', state: 'working', stale: true, last_at: NOW - QUIET_MAX_MS },
      { session_id: 'busy', state: 'working', stale: false, last_at: NOW - MIN },
    ]),
  );
  assert.deepEqual(sessions.map((s) => isActive(s)), [true, false, true]);
  assert.deepEqual(sessions.map((s) => s.quiet === true), [true, false, false]);
  assert.match(stateWords(sessions[0]), /^working, nothing heard for a while/);
});

test("Claude Code's own status settles a quiet row of this machine", () => {
  const quiet = (id: string) => mk(id, { state: 'working', quiet: true, lastAt: NOW - 40 * MIN });
  const rows = applyLiveness([quiet('b'), quiet('i'), quiet('w')], reg([['b', 'busy'], ['i', 'idle'], ['w', 'waiting']]), () => true, NOW, newLivenessMemory());
  assert.deepEqual(rows.map((s) => [s.state, s.quiet]), [['working', false], ['idle', false], ['needs_you', false]]);
});
