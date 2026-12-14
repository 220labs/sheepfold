import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { QUIET_MAX_MS, parseSessions } from '../model';
import { EXTRA_SOURCES, EXTRA_STATES, KEPT_MS, NEEDS_MAX_MS, STATE_LIMIT, stateArgs, KeptPage, PAGE_LIMIT, SOURCE_LIMIT, SOURCE_TIMEOUT_MS, NO_DOORS_FILE, cliEnv, mergePages, plainArgs, readPages, sourceArgs } from '../pages';
import * as fs from 'node:fs';

const NOW = 1_700_000_000_000;
const MIN = 60_000;

function row(id: string, source: string, minutesAgo: number, over: Record<string, unknown> = {}) {
  return { session_id: id, source, state: 'done', last_at: NOW - minutesAgo * MIN, machine: 'laptop', repo: 'github.com/example/app', ...over };
}

function page(rows: unknown[], over: Record<string, unknown> = {}): string {
  return JSON.stringify({ sessions: rows, now: NOW, next_offset: null, ...over });
}

/** A busy Claude day: the plain page is a hundred Claude Code rows from the last hour or two. */
const claudeDay = Array.from({ length: PAGE_LIMIT }, (_, i) => row(`claude-${i}`, 'claude-code', i));

/** A stub `spacesheep`: answers each `sessions list` by its `--source`, or fails it. */
function stubCli(answers: Record<string, string | Error>) {
  const calls: string[][] = [];
  const timeouts: (number | undefined)[] = [];
  const run = async (args: string[], timeoutMs?: number): Promise<string> => {
    calls.push(args);
    timeouts.push(timeoutMs);
    assert.deepEqual(args.slice(0, 2), ['sessions', 'list']);
    const i = Math.max(args.indexOf('--source'), args.indexOf('--state'));
    const answer = answers[i < 0 ? 'plain' : args[i + 1]] ?? page([]);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { run, calls, timeouts };
}

test('the plain page asks for the CLI cap, each extra source for a short page of its own', () => {
  assert.deepEqual(plainArgs(), ['sessions', 'list', '--limit', '100']);
  assert.deepEqual(sourceArgs('codex'), ['sessions', 'list', '--source', 'codex', '--limit', String(SOURCE_LIMIT)]);
  assert.deepEqual([...EXTRA_SOURCES].sort(), ['antigravity', 'codex']);
  // The CLI refuses a --source outside this pattern (exit 1) rather than answering nothing.
  for (const s of EXTRA_SOURCES) assert.match(s, /^[a-z][a-z-]{1,22}$/);
});

test('an extra source gives up sooner than the plain page, so it cannot hold the rows back long', async () => {
  const cli = stubCli({ plain: page([]) });
  await readPages(cli.run);
  assert.deepEqual(cli.timeouts, [undefined, ...[...EXTRA_SOURCES, ...EXTRA_STATES].map(() => SOURCE_TIMEOUT_MS)]);
  assert.ok(SOURCE_TIMEOUT_MS < 20_000);
});

test('a vendor row older than the plain page’s hundredth row appears, newest first', async () => {
  const cli = stubCli({
    plain: page(claudeDay, { next_offset: 100 }),
    codex: page([row('codex-1', 'codex', 300), row('codex-2', 'codex', 600)]),
    antigravity: page([row('ag-1', 'antigravity', 30)]),
  });
  const { text, failures } = await readPages(cli.run);
  assert.deepEqual(failures, []);
  assert.equal(cli.calls.length, 1 + EXTRA_SOURCES.length + EXTRA_STATES.length, 'one call per page, on the one refresh');
  const parsed = parseSessions(text);
  const ids = parsed.sessions.map((s) => s.sessionId);
  assert.equal(ids.length, PAGE_LIMIT + 3);
  assert.ok(ids.includes('codex-1') && ids.includes('codex-2') && ids.includes('ag-1'));
  assert.ok(parsed.sessions.every((s, i, all) => i === 0 || all[i - 1].lastAt >= s.lastAt), 'newest first');
  assert.equal(parsed.now, NOW, 'the plain page’s clock stands');
  assert.equal(parsed.more, true, 'the plain page’s next_offset stands: the search still says more exist');
});

test('a running session off the plain page is read by its state; one that only claims the state is not', async () => {
  assert.deepEqual(stateArgs('working'), ['sessions', 'list', '--state', 'working', '--limit', String(STATE_LIMIT)]);
  const HOURS = 60;
  const cli = stubCli({
    plain: page(claudeDay, { next_offset: 100 }),
    working: page([
      row('running', 'claude-code', 20 * HOURS, { state: 'working' }),
      row('long-command', 'claude-code', 150, { state: 'working', stale: true }),
      row('never-ended', 'claude-code', QUIET_MAX_MS / MIN, { state: 'working', stale: true }),
    ]),
    needs_you: page([
      row('asking', 'claude-code', 30 * HOURS, { state: 'needs_you' }),
      row('left-behind', 'claude-code', NEEDS_MAX_MS / MIN, { state: 'needs_you' }),
    ]),
  });
  const ids = parseSessions((await readPages(cli.run)).text).sessions.slice(PAGE_LIMIT).map((s) => s.sessionId);
  assert.deepEqual(ids, ['long-command', 'running', 'asking']);
});

test('a session on two pages appears once, as last heard', async () => {
  const cli = stubCli({
    plain: page([row('claude-0', 'claude-code', 1), row('codex-1', 'codex', 20, { state: 'idle' })]),
    codex: page([row('codex-1', 'codex', 5, { state: 'working' }), row('codex-2', 'codex', 50)]),
  });
  const parsed = parseSessions((await readPages(cli.run)).text);
  assert.deepEqual(
    parsed.sessions.map((s) => s.sessionId),
    ['claude-0', 'codex-1', 'codex-2'],
  );
  assert.equal(parsed.sessions[1].state, 'working', 'the newer word on the session wins');
});

test('one vendor call failing leaves every other row', async () => {
  const cli = stubCli({
    plain: page([row('claude-0', 'claude-code', 1)]),
    codex: new Error('✗ fetch failed'),
    antigravity: page([row('ag-1', 'antigravity', 30)]),
  });
  const { text, failures } = await readPages(cli.run);
  assert.deepEqual(failures, [{ source: 'codex', message: '✗ fetch failed', kept: false }]);
  assert.deepEqual(
    parseSessions(text).sessions.map((s) => s.sessionId),
    ['claude-0', 'ag-1'],
  );
});

test('a vendor call failing after a good one keeps that source’s last rows', async () => {
  const kept = new Map<string, KeptPage>();
  const plain = page([row('claude-0', 'claude-code', 1)]);
  await readPages(stubCli({ plain, codex: page([row('codex-1', 'codex', 300)]) }).run, kept, { now: NOW });
  const second = await readPages(stubCli({ plain, codex: new Error('timed out') }).run, kept, { now: NOW + MIN });
  assert.deepEqual(second.failures, [{ source: 'codex', message: 'timed out', kept: true }]);
  assert.deepEqual(
    parseSessions(second.text).sessions.map((s) => s.sessionId),
    ['claude-0', 'codex-1'],
  );
  // Garbage is a failure too, and does not replace the good copy.
  const third = await readPages(stubCli({ plain, codex: 'Unexpected token <' }).run, kept, { now: NOW + 2 * MIN });
  assert.deepEqual(third.failures, [{ source: 'codex', message: 'not a session list', kept: true }]);
  assert.ok(parseSessions(third.text).sessions.some((s) => s.sessionId === 'codex-1'));
});

test('a kept page stands in for minutes, not for ever: an answered session must not come back', async () => {
  const kept = new Map<string, KeptPage>();
  const plain = page([row('claude-0', 'claude-code', 1)]);
  await readPages(stubCli({ plain, codex: page([row('codex-1', 'codex', 3, { state: 'needs_you' })]) }).run, kept, { now: NOW });
  const late = await readPages(stubCli({ plain, codex: new Error('timed out') }).run, kept, { now: NOW + KEPT_MS + 1 });
  assert.deepEqual(
    parseSessions(late.text).sessions.map((s) => s.sessionId),
    ['claude-0'],
  );
  assert.equal(kept.has('codex'), false, 'the old copy is gone, not just skipped');
  assert.deepEqual(late.failures, [{ source: 'codex', message: 'timed out', kept: false }], 'and the log is told the rows went');
});

test('a killed extra call says it timed out, as its message does not', async () => {
  const timeout = Object.assign(new Error('Command failed: spacesheep sessions list --source codex --limit 20'), { killed: true });
  const { failures } = await readPages(stubCli({ plain: page([]), codex: timeout }).run);
  assert.deepEqual(failures, [{ source: 'codex', message: `no answer in ${SOURCE_TIMEOUT_MS / 1000} s`, kept: false }]);
});

test('the plain page failing is the refresh failing, whatever the vendors say', async () => {
  const missing = new Error('spacesheep CLI not found');
  const cli = stubCli({ plain: missing, codex: page([row('codex-1', 'codex', 3)]) });
  await assert.rejects(readPages(cli.run), (e) => e === missing);
});

test('a source the CLI does not know answers nothing and changes nothing', async () => {
  const plain = page([row('claude-0', 'claude-code', 1)]);
  const cli = stubCli({ plain, 'no-such-harness': page([]) });
  const { text, failures } = await readPages(cli.run, new Map(), { sources: ['no-such-harness'] });
  assert.deepEqual(failures, []);
  assert.equal(text, plain, 'the plain page as the CLI sent it');
});

test('a plain page that is not a list comes back as it was, for parseSessions to refuse', () => {
  assert.equal(mergePages('nope', [page([row('codex-1', 'codex', 3)])]), 'nope');
  assert.throws(() => parseSessions(mergePages('nope', [])), /did not return JSON/);
});

test('rows with no time or no id are kept or dropped as parseSessions would', () => {
  const merged = JSON.parse(
    mergePages(page([row('a', 'claude-code', 1), { session_id: 'b', source: 'claude-code' }]), [
      page([{ source: 'codex' }, row('c', 'codex', 2)]),
    ]),
  ) as { sessions: { session_id?: string }[] };
  assert.deepEqual(
    merged.sessions.map((s) => s.session_id),
    ['a', 'c', 'b'],
    'a row with no time sorts last; an extra row with no id is dropped',
  );
});

test('every CLI call gets the empty doors table, so the CLI runs its own sessions list', () => {
  // The CLI refuses a table without `services` (lib/doors.js `isTable`), and an empty one matches no
  // command: `sessions list` stays the CLI's own, with the JSON Sheepfold reads.
  const table = JSON.parse(fs.readFileSync(NO_DOORS_FILE, 'utf8'));
  assert.deepEqual(table, { services: [] });
  const env = cliEnv({ PATH: '/bin' });
  assert.equal(env.SPACESHEEP_DOORS_FILE, NO_DOORS_FILE);
  assert.equal(env.PATH, '/bin', 'the rest of the environment passes through');
  assert.equal(cliEnv({ SPACESHEEP_DOORS_FILE: '/own.json' }).SPACESHEEP_DOORS_FILE, '/own.json', "a person's own table wins");
});
