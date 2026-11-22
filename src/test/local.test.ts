import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ChildLinks,
  FIRST_USER_MAX,
  REMOTE_WRITE_COMMAND,
  SCAN_LIMIT,
  TranscriptIndex,
  deletePending,
  deletePendingIf,
  dirExists,
  projectDirName,
  pendingFile,
  readCliSettings,
  readPending,
  scanTranscript,
  TAIL_LIMIT,
  TAIL_MAX,
  tailEffort,
  writePending,
  writePendingOverSsh,
  CodexEfforts,
  codexSessionsDir,
} from '../local';
import { decidePending } from '../model';

test('readCliSettings reads only machine and appOrigin, where the CLI keeps them', () => {
  const home = tmp();
  assert.deepEqual(readCliSettings({}, home), { machine: null, appOrigin: null }, 'no config: the defaults');
  const dir = path.join(home, '.config', 'spacesheep');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ key: 'ss_synthetic', machine: 'studio ', appOrigin: 'https://site.example/' }));
  const c = readCliSettings({}, home);
  assert.deepEqual(c, { machine: 'studio ', appOrigin: 'https://site.example' }, 'as the CLI reports it, untrimmed');
  assert.equal(JSON.stringify(c).includes('ss_synthetic'), false, 'the key never comes out');
  assert.equal(readCliSettings({ SPACESHEEP_APP_ORIGIN: 'https://other.example' }, home).appOrigin, 'https://other.example');
  const xdg = tmp();
  fs.mkdirSync(path.join(xdg, 'spacesheep'));
  fs.writeFileSync(path.join(xdg, 'spacesheep', 'config.json'), '{"machine":"xdg"}');
  assert.equal(readCliSettings({ XDG_CONFIG_HOME: xdg }, home).machine, 'xdg');
  assert.equal(readCliSettings({ SPACESHEEP_CONFIG_DIR: path.join(xdg, 'spacesheep'), XDG_CONFIG_HOME: home }, home).machine, 'xdg');
  fs.writeFileSync(path.join(dir, 'config.json'), 'not json');
  assert.deepEqual(readCliSettings({}, home), { machine: null, appOrigin: null });
});

// Synthetic transcripts in a temp dir; nothing here is real session data.
function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sheepfold-test-'));
}

function writeTranscript(configDir: string, project: string, id: string, lines: unknown[]): string {
  const dir = path.join(configDir, 'projects', project);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
  return file;
}

const user = (text: unknown, extra: object = {}) => ({ type: 'user', message: { role: 'user', content: text }, ...extra });

test('finds a transcript under any project dir and reads the first real user message', () => {
  const cfg = tmp();
  writeTranscript(cfg, '-proj-a', 'id-a', [
    { type: 'summary', summary: 'x' },
    user('caveat text', { isMeta: true }),
    user([{ type: 'text', text: 'Please  fix\nthe build' }]),
    user('second'),
  ]);
  writeTranscript(cfg, '-proj-b', 'id-b', [{ type: 'assistant', message: {} }]);
  const idx = new TranscriptIndex(cfg);
  assert.deepEqual(idx.info('id-a'), { found: true, hasUser: true, firstUser: 'Please fix the build', entrypoint: null, cwd: null, title: null });
  assert.deepEqual(idx.info('id-b'), { found: true, hasUser: false, firstUser: null, entrypoint: null, cwd: null, title: null });
  assert.deepEqual(idx.info('nope'), { found: false, hasUser: false, firstUser: null, entrypoint: null, cwd: null, title: null });
  assert.ok(idx.find('id-a')?.endsWith(path.join('-proj-a', 'id-a.jsonl')));
});

test('the first prompt is collapsed before the 200-character cut, so leading space costs nothing', () => {
  const cfg = tmp();
  writeTranscript(cfg, 'p', 'ws', [user(' '.repeat(120) + '\n'.repeat(75) + 'Fix the login bug')]);
  assert.equal(new TranscriptIndex(cfg).info('ws').firstUser, 'Fix the login bug');
});

test('a session id with a path in it never names a file outside projects/', () => {
  const cfg = tmp();
  fs.writeFileSync(path.join(cfg, 'secret.jsonl'), JSON.stringify(user('SECRET')) + '\n');
  fs.mkdirSync(path.join(cfg, 'projects'), { recursive: true });
  assert.equal(new TranscriptIndex(cfg).info('../../secret', '/w').found, false);
});

test('a transcript of exactly SCAN_LIMIT bytes is scanned again as it grows', () => {
  const cfg = tmp();
  const file = writeTranscript(cfg, 'p', 'big', [{ type: 'assistant', message: {} }]);
  const pad = SCAN_LIMIT - fs.statSync(file).size;
  fs.appendFileSync(file, 'x'.repeat(pad - 1) + '\n');
  assert.equal(fs.statSync(file).size, SCAN_LIMIT);
  const idx = new TranscriptIndex(cfg);
  assert.equal(idx.info('big').hasUser, false);
  fs.appendFileSync(file, JSON.stringify(user('later')) + '\n');
  assert.equal(idx.info('big').hasUser, true);
});

test('meta-only and tool-result-only transcripts', () => {
  const cfg = tmp();
  writeTranscript(cfg, 'p', 'meta', [user('x', { isMeta: true })]);
  writeTranscript(cfg, 'p', 'cmd', [user('<command-name>/clear</command-name>')]);
  const idx = new TranscriptIndex(cfg);
  assert.equal(idx.info('meta').hasUser, false);
  // a slash-command line is a real user line but a poor label
  assert.deepEqual(idx.info('cmd'), { found: true, hasUser: true, firstUser: null, entrypoint: null, cwd: null, title: null });
});

test('a missing config dir finds nothing, and does not throw', () => {
  const idx = new TranscriptIndex(path.join(tmp(), 'absent'));
  assert.equal(idx.info('x').found, false);
});

test('the listing is cached until reset(); scans are cached per mtime and size', () => {
  const cfg = tmp();
  const idx = new TranscriptIndex(cfg);
  assert.equal(idx.find('late'), null);
  const file = writeTranscript(cfg, 'p', 'late', [user('first')]);
  assert.equal(idx.find('late'), null, 'cached listing');
  idx.reset();
  assert.equal(idx.info('late').firstUser, 'first');
  // rewritten shorter, so not an append: the scan is redone
  fs.writeFileSync(file, JSON.stringify(user('x')) + '\n');
  fs.utimesSync(file, new Date(2030, 0, 1), new Date(2030, 0, 1));
  assert.equal(idx.info('late').firstUser, 'x');
});

test('projectDirName encodes a cwd as Claude Code names its project folder', () => {
  assert.equal(projectDirName('/home/user/projects/my_app'), '-home-user-projects-my-app');
  assert.equal(projectDirName('/home/user/app/.claude/worktrees/x/'), '-home-user-app--claude-worktrees-x');
  assert.equal(projectDirName('C:\\Users\\me\\app'), 'C--Users-me-app');
});

test('a session\'s own project folder is looked in first; the listing only on a miss', () => {
  const cfg = tmp();
  writeTranscript(cfg, '-work-app', 'direct', [user('found directly')]);
  writeTranscript(cfg, '-elsewhere', 'moved', [user('found by listing')]);
  const idx = new TranscriptIndex(cfg);
  assert.equal(idx.info('direct', '/work/app').firstUser, 'found directly');
  assert.equal(idx.stats.listings, 0, 'no project folder listed');
  // the cwd encodes to a folder without it: one listing finds it, and it is remembered
  assert.equal(idx.info('moved', '/work/app').firstUser, 'found by listing');
  assert.equal(idx.stats.listings, 1);
  idx.reset();
  assert.equal(idx.info('moved', '/work/app').firstUser, 'found by listing');
  assert.equal(idx.stats.listings, 1, 'the path found last time is tried before listing again');
  // a session with no transcript here costs one listing per reset, not one per lookup
  idx.reset();
  assert.equal(idx.info('gone', '/work/app').found, false);
  assert.equal(idx.info('gone2', '/work/app').found, false);
  assert.equal(idx.stats.listings, 2);
});

test('a finished scan is kept while the transcript grows; an unfinished one is redone', () => {
  const cfg = tmp();
  const file = writeTranscript(cfg, '-w', 'done', [{ type: 'summary' }, user('the ask')]);
  const open = writeTranscript(cfg, '-w', 'open', [{ type: 'summary' }]);
  const idx = new TranscriptIndex(cfg);
  assert.equal(idx.info('done', '/w').firstUser, 'the ask');
  assert.equal(idx.info('open', '/w').hasUser, false);
  assert.equal(idx.stats.scans, 2);
  // a working session appends a turn to each
  fs.appendFileSync(file, JSON.stringify({ type: 'assistant', message: { content: 'reply' } }) + '\n');
  fs.appendFileSync(open, JSON.stringify(user('now an ask')) + '\n');
  for (const f of [file, open]) fs.utimesSync(f, new Date(2030, 0, 1), new Date(2030, 0, 1));
  assert.equal(idx.info('done', '/w').firstUser, 'the ask');
  assert.equal(idx.stats.scans, 2, 'the finished scan is not redone');
  assert.equal(idx.info('open', '/w').firstUser, 'now an ask');
  assert.equal(idx.stats.scans, 3, 'the unfinished one is');
});

test('scans of transcripts not looked up since the last reset are dropped', () => {
  const cfg = tmp();
  writeTranscript(cfg, '-w', 'a', [user('a')]);
  const idx = new TranscriptIndex(cfg);
  idx.info('a', '/w');
  idx.reset(); // looked up in this round: kept
  idx.info('a', '/w');
  assert.equal(idx.stats.scans, 1);
  idx.reset();
  idx.reset(); // a round without it: dropped
  idx.info('a', '/w');
  assert.equal(idx.stats.scans, 2);
});

test('the first user message is cut to FIRST_USER_MAX characters, never half a pair', () => {
  const cfg = tmp();
  writeTranscript(cfg, 'p', 'long', [user('w'.repeat(5000))]);
  writeTranscript(cfg, 'p', 'pair', [user('a'.repeat(FIRST_USER_MAX - 1) + '😀 tail')]);
  const idx = new TranscriptIndex(cfg);
  assert.equal(idx.info('long').firstUser, 'w'.repeat(FIRST_USER_MAX));
  assert.equal(idx.info('pair').firstUser, 'a'.repeat(FIRST_USER_MAX - 1));
});

test('ChildLinks: a half-written link is not cached, so it shows once complete', () => {
  const dir = tmp();
  const file = path.join(dir, 'child-1.json');
  const when = new Date(2030, 0, 1);
  fs.writeFileSync(file, '{"parent": "par');
  fs.utimesSync(file, when, when);
  const links = new ChildLinks(dir);
  assert.deepEqual([...links.read()], []);
  // completed within the same mtime tick: a cached failure would hide it for good
  fs.writeFileSync(file, '{"parent": "parent-1"}');
  fs.utimesSync(file, when, when);
  assert.deepEqual([...links.read()], [['child-1', 'parent-1']]);
});

test('ChildLinks: a rewrite with the same mtime but another size is read again', () => {
  const dir = tmp();
  const file = path.join(dir, 'child-1.json');
  const when = new Date(2030, 0, 1);
  fs.writeFileSync(file, '{"parent": "p1"}');
  fs.utimesSync(file, when, when);
  const links = new ChildLinks(dir);
  assert.equal(links.read().get('child-1'), 'p1');
  fs.writeFileSync(file, '{"parent": "p-two"}');
  fs.utimesSync(file, when, when);
  assert.equal(links.read().get('child-1'), 'p-two');
  fs.unlinkSync(file);
  assert.equal(links.read().size, 0);
});

test('the scan stops at the limit; a big file with nothing found counts as non-empty', () => {
  const cfg = tmp();
  const filler = JSON.stringify({ type: 'assistant', message: { content: 'y'.repeat(1000) } });
  const lines: string[] = [];
  for (let i = 0; i < Math.ceil(SCAN_LIMIT / filler.length) + 10; i++) lines.push(filler);
  const big = writeTranscript(cfg, 'p', 'big', lines);
  assert.deepEqual(scanTranscript(big), { found: true, hasUser: true, firstUser: null, entrypoint: null, cwd: null, title: null });
  // a user line past the limit is not read, but the big-file rule still says non-empty
  const late = writeTranscript(cfg, 'p', 'big-late', [...lines, user('too late')]);
  assert.equal(scanTranscript(late).firstUser, null);
});

test('a final line without a trailing newline, and a line longer than a chunk', () => {
  const cfg = tmp();
  const dir = path.join(cfg, 'projects', 'p');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'nonl.jsonl'), JSON.stringify(user('no newline')));
  const wide = JSON.stringify({ type: 'assistant', message: { content: 'z'.repeat(100_000) } });
  fs.writeFileSync(path.join(dir, 'wide.jsonl'), wide + '\n' + JSON.stringify(user('after wide')) + '\n');
  fs.writeFileSync(path.join(dir, 'utf.jsonl'), JSON.stringify(user('naïve — ünï')) + '\n');
  const idx = new TranscriptIndex(cfg);
  assert.equal(idx.info('nonl').firstUser, 'no newline');
  assert.equal(idx.info('wide').firstUser, 'after wide');
  assert.equal(idx.info('utf').firstUser, 'naïve — ünï');
});

test('dirExists', () => {
  const d = tmp();
  assert.equal(dirExists(d), true);
  assert.equal(dirExists(path.join(d, 'nope')), false);
  const f = path.join(d, 'file');
  fs.writeFileSync(f, '');
  assert.equal(dirExists(f), false);
});

test('setConfigDir switches the lookup', () => {
  const a = tmp();
  const b = tmp();
  writeTranscript(b, 'p', 'only-b', [user('hi')]);
  const idx = new TranscriptIndex(a);
  assert.equal(idx.info('only-b').found, false);
  idx.setConfigDir(b);
  assert.equal(idx.info('only-b').found, true);
});

test('pending file: write (atomic, creates the dir), read, delete', () => {
  const home = tmp();
  assert.equal(readPending(home), undefined);
  const p = { sessionId: 'id-1', folder: '/work/app', at: 1_800_000_000_000 };
  writePending(home, p);
  assert.deepEqual(readPending(home), p);
  assert.deepEqual(fs.readdirSync(path.dirname(pendingFile(home))), ['pending.json'], 'no tmp file left behind');
  writePending(home, { ...p, sessionId: 'id-2' });
  assert.equal((readPending(home) as { sessionId: string }).sessionId, 'id-2');
  deletePending(home);
  assert.equal(readPending(home), undefined);
  deletePending(home); // already gone: no throw
});

test('deletePendingIf removes only the hand-over it was given', () => {
  const home = tmp();
  const p = { sessionId: 'id', folder: '/work/app', at: 1_800_000_000_000 };
  writePending(home, { ...p, at: p.at + 5 }); // a newer click replaced it
  assert.equal(deletePendingIf(home, p), false);
  assert.notEqual(readPending(home), undefined);
  writePending(home, p);
  assert.equal(deletePendingIf(home, p), true);
  assert.equal(readPending(home), undefined);
  assert.equal(deletePendingIf(home, p), false, 'already gone');
});

test('pending file: unreadable JSON reads as null, which decidePending clears', () => {
  const home = tmp();
  fs.mkdirSync(path.dirname(pendingFile(home)), { recursive: true });
  fs.writeFileSync(pendingFile(home), '{not json');
  assert.equal(readPending(home), null);
  assert.deepEqual(decidePending(readPending(home), 1, ['/x']), { run: null, clear: true });
});

test('pending file feeds decidePending: fires for this window, expires after two minutes', () => {
  const home = tmp();
  const at = 1_800_000_000_000;
  writePending(home, { sessionId: 'id', folder: '/work/app', at });
  assert.equal(decidePending(readPending(home), at + 1000, ['/work/app']).run?.sessionId, 'id');
  // expired but kept a moment, so the clicking window can still see no window took it
  assert.deepEqual(decidePending(readPending(home), at + 121_000, ['/work/app']), { run: null, clear: false });
  assert.deepEqual(decidePending(readPending(home), at + 126_000, ['/work/app']), { run: null, clear: true });
});

// A stand-in `ssh`: runs its last argument (the remote command) in a shell with HOME set to a
// temp "remote home", stdin passed through. Exercises the real command string end to end.
function fakeSsh(dir: string, body: string): string {
  const file = path.join(dir, 'fake-ssh');
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

test('writePendingOverSsh: sends the JSON on stdin through BatchMode ssh', async () => {
  const bin = tmp();
  const remoteHome = tmp();
  const argsFile = path.join(bin, 'args');
  const ssh = fakeSsh(
    bin,
    `printf '%s\\n' "$@" > '${argsFile}'\nfor a; do cmd="$a"; done\nHOME='${remoteHome}' exec sh -c "$cmd"`,
  );
  const p = { sessionId: 'id-r', folder: '/srv/app', at: 5 };
  await writePendingOverSsh('server', p, ssh);
  assert.deepEqual(readPending(remoteHome), p);
  const args = fs.readFileSync(argsFile, 'utf8').split('\n');
  assert.deepEqual(args.slice(0, 5), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', 'server']);
  assert.equal(args[5], REMOTE_WRITE_COMMAND);
});

test('writePendingOverSsh: rejects with the first line of ssh\'s error', async () => {
  const bin = tmp();
  const ssh = fakeSsh(bin, `echo 'Permission denied (publickey).' >&2\necho more >&2\nexit 255`);
  await assert.rejects(writePendingOverSsh('server', { sessionId: 'a', folder: '/f', at: 1 }, ssh), {
    message: 'Permission denied (publickey).',
  });
  await assert.rejects(writePendingOverSsh('server', { sessionId: 'a', folder: '/f', at: 1 }, path.join(bin, 'missing')), {
    message: 'ssh not found',
  });
  await assert.rejects(writePendingOverSsh('-oProxyCommand=x', { sessionId: 'a', folder: '/f', at: 1 }, ssh), /invalid ssh host/);
});

test('scan returns the first entrypoint a line carries', () => {
  const cfg = tmp();
  writeTranscript(cfg, 'p', 'sdk', [
    { type: 'summary' },
    user('go', { entrypoint: 'sdk-cli' }),
    user('later', { entrypoint: 'cli' }),
  ]);
  writeTranscript(cfg, 'p', 'plain', [user('hi', { entrypoint: 'cli' })]);
  writeTranscript(cfg, 'p', 'none', [user('hi')]);
  const idx = new TranscriptIndex(cfg);
  assert.equal(idx.info('sdk').entrypoint, 'sdk-cli');
  assert.equal(idx.info('plain').entrypoint, 'cli');
  assert.equal(idx.info('none').entrypoint, null);
});

// ---- v0.8: the effort of a transcript's newest turn ---------------------------------------------

test('tailEffort takes the newest assistant line with a string effort', () => {
  const dir = tmp();
  const file = writeTranscript(dir, '-p', 's1', [
    { type: 'user', message: { content: 'hi' } },
    { type: 'assistant', effort: 'low', message: { content: 'a' } },
    { type: 'assistant', effort: 'xhigh', message: { content: 'b' } },
    { type: 'user', effort: 'max', message: { content: 'not an assistant line' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', input: { effort: 'max' } }] } },
  ]);
  assert.equal(tailEffort(file), 'xhigh', 'newest assistant turn that has one; a tool input is not a turn');
  assert.equal(tailEffort(path.join(dir, 'missing.jsonl')), null);
  const none = writeTranscript(dir, '-p', 's2', [{ type: 'user', message: { content: 'hi' } }]);
  assert.equal(tailEffort(none), null);
  const num = writeTranscript(dir, '-p', 's3', [{ type: 'assistant', effort: 5 }]);
  assert.equal(tailEffort(num), null, 'a number is no effort');
});

test('tailEffort reads only the end of a big file and skips a cut first line', () => {
  const dir = tmp();
  const pad = { type: 'user', message: { content: 'x'.repeat(2000) } };
  const head = [{ type: 'assistant', effort: 'low' }, ...Array.from({ length: 60 }, () => pad)];
  const file = writeTranscript(dir, '-p', 'big', head);
  assert.ok(fs.statSync(file).size > TAIL_LIMIT);
  assert.equal(tailEffort(file), 'low', 'no turn in the first tail: the read widens to the early one');
  const far = writeTranscript(dir, '-p', 'far', [{ type: 'assistant', effort: 'low' }, { type: 'user', message: { content: 'x'.repeat(TAIL_MAX) } }]);
  assert.equal(tailEffort(far), null, 'a turn beyond TAIL_MAX is not read');
  fs.appendFileSync(file, JSON.stringify({ type: 'assistant', effort: 'max' }) + '\n');
  assert.equal(tailEffort(file), 'max');
  // a tail that starts inside a line must not read that fragment as JSON
  const cut = path.join(dir, 'cut.jsonl');
  const frag = `${'y'.repeat(TAIL_LIMIT)}"effort":"low"}\n`;
  fs.writeFileSync(cut, frag + JSON.stringify({ type: 'assistant', effort: 'medium' }) + '\n');
  assert.equal(tailEffort(cut), 'medium');
  fs.writeFileSync(cut, 'not json\n' + JSON.stringify({ type: 'assistant', effort: 'high' }) + '\n{"type":"assis');
  assert.equal(tailEffort(cut), 'high', 'a half-written last line is skipped');
});

test('TranscriptIndex.effort re-reads only when the size changed', () => {
  const dir = tmp();
  const file = writeTranscript(dir, '-work-app', 'sess1', [{ type: 'assistant', effort: 'high' }]);
  const idx = new TranscriptIndex(dir);
  assert.equal(idx.effort('sess1', '/work/app'), 'high');
  assert.equal(idx.effort('sess1', '/work/app'), 'high');
  assert.equal(idx.stats.tails, 1, 'the second look read nothing');
  fs.appendFileSync(file, JSON.stringify({ type: 'assistant', effort: 'max' }) + '\n');
  assert.equal(idx.effort('sess1', '/work/app'), 'max');
  assert.equal(idx.stats.tails, 2);
  idx.reset();
  assert.equal(idx.effort('nothing', '/work/app'), null, 'no transcript here: unknown');
  idx.reset();
  idx.reset();
  assert.equal(idx.effort('sess1', '/work/app'), 'max');
  assert.equal(idx.stats.tails, 3, 'a file not looked up between two resets is forgotten');
});

test('Codex: the newest turn_context of its rollout, found by the session id around its start', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sheepfold-codex-'));
  const at = new Date(2026, 10, 4, 12).getTime();
  const day = path.join(dir, '2026', '11', '04');
  fs.mkdirSync(day, { recursive: true });
  const file = path.join(day, 'rollout-2026-11-04T12-00-00-abc-123.jsonl');
  const turn = (effort: string) => JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6-astra', effort } });
  fs.writeFileSync(file, [turn('low'), turn('high'), JSON.stringify({ type: 'event_msg', payload: { effort: 'max' } })].join('\n') + '\n');
  const efforts = new CodexEfforts(dir);
  assert.equal(efforts.effort('abc-123', at), 'high');
  fs.appendFileSync(file, turn('xhigh') + '\n');
  assert.equal(efforts.effort('abc-123', at), 'xhigh', 'a grown file is read again');
  assert.equal(efforts.effort('nope', at), null);
  assert.equal(efforts.effort('abc-123', 0), 'xhigh', 'a file found once is kept');
  assert.equal(new CodexEfforts(dir).effort('abc-123', 0), null, 'no start, nowhere to look');
  let now = 0;
  const late = new CodexEfforts(dir, 1000, () => now);
  assert.equal(late.effort('later-1', at), null, 'not written yet');
  fs.writeFileSync(path.join(day, 'rollout-2026-11-04T12-05-00-later-1.jsonl'), turn('medium') + '\n');
  assert.equal(late.effort('later-1', at), null, 'a miss is not looked for again at once');
  now = 1000;
  assert.equal(late.effort('later-1', at), 'medium', 'but is once its wait is over');
  fs.rmSync(dir, { recursive: true });
});

test('codexSessionsDir: CODEX_HOME, else .codex in the home folder', () => {
  assert.equal(codexSessionsDir({ CODEX_HOME: '/x' }, '/h'), path.join('/x', 'sessions'));
  assert.equal(codexSessionsDir({}, '/h'), path.join('/h', '.codex', 'sessions'));
});
