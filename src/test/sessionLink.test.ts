import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { TranscriptInfo, classify, isLocal } from '../model';
import {
  CONFIDENTIAL_TITLE,
  findSession,
  unlistedMessage,
  DEFAULT_LINK_PORT,
  confidentialFromEnv,
  formatLine,
  handlerId,
  handlerUri,
  hopId,
  hopUrl,
  isConfidential,
  linkSource,
  linkText,
  matchRef,
  parseSessionRef,
  sessionFromTranscript,
} from '../sessionLink';

const UUID = '0b1c2d3e-4f50-4617-8899-aabbccddeeff';

test('a ref is a uuid, source:uuid, a prefix of 8 or more, or a link this module made', () => {
  assert.deepEqual(parseSessionRef(UUID), { id: UUID, source: null, whole: true });
  assert.deepEqual(parseSessionRef(` claude-code:${UUID} `), { id: UUID, source: 'claude-code', whole: true });
  assert.deepEqual(parseSessionRef('0b1c2d3e'), { id: '0b1c2d3e', source: null, whole: false });
  assert.deepEqual(parseSessionRef(hopUrl(UUID)), { id: UUID, source: null, whole: true });
  assert.deepEqual(parseSessionRef(handlerUri('vscode', UUID)), { id: UUID, source: null, whole: true });
  assert.deepEqual(parseSessionRef(`https://spacesheep.dev/sessions/codex/${UUID}`), { id: UUID, source: 'codex', whole: true });
  // A Codex thread id is no UUID but still an id.
  assert.deepEqual(parseSessionRef('codex:thread_abc123'), { id: 'thread_abc123', source: 'codex', whole: false });
  // A whole UUID in capitals is the same session: transcripts and the CLI keep it lower-case.
  assert.deepEqual(parseSessionRef(UUID.toUpperCase()), { id: UUID, source: null, whole: true });
});

test('a ref refuses anything that could reach a header, a path or a shell', () => {
  for (const bad of ['', '0b1c2d3', '../../etc/passwd', 'a b c d e f', `${UUID}\r\nX: 1`, 'Bad Source:0b1c2d3e', '0b1c2d3e;rm', 'https://example.com/other/0b1c2d3e']) {
    assert.equal(parseSessionRef(bad), null, bad);
  }
});

test('the hop URL and the handler URI each give back the id they carry', () => {
  assert.equal(hopUrl(UUID), `http://127.0.0.1:${DEFAULT_LINK_PORT}/session/${UUID}`);
  assert.equal(hopUrl(UUID, 5000), `http://127.0.0.1:5000/session/${UUID}`);
  assert.equal(hopId(new URL(hopUrl(UUID)).pathname), UUID);
  assert.equal(hopId('/session/'), null);
  assert.equal(hopId('/session/%E0%A4%A'), null); // bad escape
  assert.equal(hopId('/session/a%0d%0aLocation:x'), null);
  assert.equal(hopId('/other/' + UUID), null);
  assert.equal(handlerUri('vscode-insiders', UUID), `vscode-insiders://220labs.sheepfold/open?id=${UUID}`);
  assert.equal(handlerId(`?id=${UUID}`), UUID);
  assert.equal(handlerId(`id=${UUID}`), UUID);
  assert.equal(handlerId('id=x%0a'), null);
  assert.equal(handlerId(''), null);
});

test('matchRef: the exact id first, else every id it starts, the source when given', () => {
  const rows = [
    { sessionId: UUID, source: 'claude-code' },
    { sessionId: '0b1c2d3e-ffff-4617-8899-aabbccddeeff', source: 'codex' },
    { sessionId: '99999999-0000-4000-8000-000000000000', source: 'claude-code' },
  ];
  assert.deepEqual(matchRef(parseSessionRef(UUID)!, rows), [rows[0]]);
  assert.equal(matchRef(parseSessionRef('0b1c2d3e')!, rows).length, 2);
  assert.deepEqual(matchRef(parseSessionRef('codex:0b1c2d3e')!, rows), [rows[1]]);
  assert.deepEqual(matchRef(parseSessionRef('0B1C2D3E-FFFF')!, rows), [rows[1]]);
  assert.deepEqual(matchRef(parseSessionRef('12345678')!, rows), []);
});

test('the line is a Markdown link, the short id and the machine', () => {
  const line = formatLine({ title: 'Fix the build', id: UUID, machine: 'laptop', confidential: false, onSpacesheep: true, link: hopUrl(UUID) });
  assert.equal(line, `[Fix the build](${hopUrl(UUID)}) · 0b1c2d3e · laptop`);
});

test('a title cannot break the link: one line; brackets, backslashes, backticks and < escaped', () => {
  assert.equal(linkText('a [b]\n c\\d'), 'a \\[b\\] c\\\\d');
  assert.equal(linkText('run `npm <b>'), 'run \\`npm \\<b>');
  assert.match(formatLine({ title: 't', id: UUID, machine: 'lap\ntop', confidential: false, onSpacesheep: true, link: 'http://x' }), / · lap top$/);
  const line = formatLine({ title: 'see ](http://evil)', id: UUID, machine: 'laptop', confidential: false, onSpacesheep: true, link: 'http://x' });
  assert.equal(line, '[see \\](http://evil)](http://x) · 0b1c2d3e · laptop');
});

test('no title: the short id stands in; no machine: said so', () => {
  const line = formatLine({ title: null, id: UUID, machine: null, confidential: false, onSpacesheep: false, link: hopUrl(UUID) });
  assert.equal(line, `[0b1c2d3e](${hopUrl(UUID)}) · 0b1c2d3e · unknown machine · not on spacesheep`);
});

test('spacesheep unasked: the line says so, never that the session is not there', () => {
  const line = formatLine({ title: 't', id: UUID, machine: 'laptop', confidential: false, onSpacesheep: null, link: 'http://x' });
  assert.equal(line, '[t](http://x) · 0b1c2d3e · laptop · spacesheep not reached');
});

test('a confidential scope never prints its title', () => {
  const line = formatLine({ title: 'The secret project', id: UUID, machine: 'laptop', confidential: true, onSpacesheep: false, link: hopUrl(UUID) });
  assert.equal(line, `[${CONFIDENTIAL_TITLE}](${hopUrl(UUID)}) · 0b1c2d3e · laptop · not on spacesheep`);
  assert.ok(!line.includes('secret'));
});

test('no link: the title as code', () => {
  assert.equal(
    formatLine({ title: 'a `b`', id: UUID, machine: 'laptop', confidential: false, onSpacesheep: false, link: null }),
    "`a 'b'` · 0b1c2d3e · laptop · not on spacesheep",
  );
});

test('isConfidential: inside a listed folder; an unknown folder counts once any is listed', () => {
  const home = '/home/u';
  assert.equal(isConfidential('/work/client/app', ['/work/client'], home), true);
  assert.equal(isConfidential('~/client/app', ['/home/u/client'], home), true);
  assert.equal(isConfidential('/work/clientele', ['/work/client'], home), false);
  assert.equal(isConfidential(null, ['/work/client'], home), true);
  assert.equal(isConfidential(null, [], home), false);
  assert.equal(isConfidential('/work/client', [], home), false);
});

test('SHEEPFOLD_CONFIDENTIAL splits as PATH does', () => {
  assert.deepEqual(confidentialFromEnv('/a: /b ::', ':'), ['/a', '/b']);
  assert.deepEqual(confidentialFromEnv('C:\\a;D:\\b', ';'), ['C:\\a', 'D:\\b']);
  assert.deepEqual(confidentialFromEnv(undefined, ':'), []);
});

test('an unlisted session is judged as its row would be, from its transcript', () => {
  const home = '/home/u';
  const t = { found: true, hasUser: true, firstUser: 'go', cwd: '/home/u/app', title: 'named', entrypoint: 'cli' };
  const kind = (tr: TranscriptInfo, folders: string[], exists = true) =>
    classify(sessionFromTranscript(UUID, tr), { local: true, folders, home, transcript: () => tr, dirExists: () => exists }).kind;
  assert.equal(kind(t, ['/home/u/app']), 'here');
  assert.equal(kind({ ...t, cwd: '/home/u/app/.claude/worktrees/x' }, ['/home/u/app']), 'here');
  assert.equal(kind(t, ['/home/u/other']), 'otherFolder');
  assert.equal(kind({ ...t, entrypoint: 'sdk-cli' }, ['/home/u/app']), 'sdk');
  assert.equal(kind({ ...t, hasUser: false }, ['/home/u/app']), 'empty');
  assert.equal(kind(t, ['/home/u/app/sub'], false), 'noTranscript');
  const row = sessionFromTranscript(UUID, t);
  assert.equal(row.title, 'named');
  assert.equal(row.machine, null);
  assert.equal(isLocal(row.machine, 'any-host', []), true);
});

test('findSession: found in any source; missing only when every source said not found', async () => {
  const row = { source: 'codex', session_id: UUID, machine: 'desk', title: 'Old one', state: 'idle' };
  const calls: string[][] = [];
  const run = (answers: Record<string, string | Error>) => async (args: string[]) => {
    calls.push(args);
    const a = answers[args[4]];
    if (a instanceof Error) throw a;
    return a;
  };
  const notFound = JSON.stringify({ error: 'Session not found.' });
  const found = await findSession(run({ 'claude-code': notFound, codex: JSON.stringify({ session: row }) }), UUID, ['claude-code', 'codex']);
  assert.equal(found.kind, 'found');
  assert.equal(found.kind === 'found' && found.s.title, 'Old one');
  assert.deepEqual(calls[0], ['sessions', 'get', UUID, '--source', 'claude-code', '--limit', '1']);
  assert.deepEqual(await findSession(run({ 'claude-code': notFound, codex: notFound }), UUID, ['claude-code', 'codex']), { kind: 'missing' });
  const failed = await findSession(run({ 'claude-code': notFound, codex: new Error('timed out') }), UUID, ['claude-code', 'codex']);
  assert.deepEqual(failed, { kind: 'failed', why: 'timed out' });
  assert.equal((await findSession(run({ 'claude-code': 'not json' }), UUID, ['claude-code'])).kind, 'failed');
  assert.equal((await findSession(run({ 'claude-code': JSON.stringify({ error: 'Unauthorized' }) }), UUID, ['claude-code'])).kind, 'failed');
});

test('a click that opens nothing says whether spacesheep lacks it or was not reached, and why', () => {
  assert.equal(unlistedMessage('0b1c2d3e', false, null), "Session 0b1c2d3e is not on spacesheep. Its transcript is not on this machine.");
  assert.equal(unlistedMessage('0b1c2d3e', null, null), "Session 0b1c2d3e: spacesheep was not reached. Its transcript is not on this machine.");
  assert.match(unlistedMessage('x', false, { kind: 'otherFolder', folder: '/work/app' }), /ran in \/work\/app/);
  assert.match(unlistedMessage('x', false, { kind: 'sdk' }), /Agent SDK/);
  assert.match(unlistedMessage('x', false, { kind: 'noTranscript', cwdGone: true }), /folder was removed/);
});

test('the confidential gate errs wide: case where the file system ignores it, and / holds all', () => {
  const home = '/home/u';
  assert.equal(isConfidential('/work/Projects/Client/app', ['/work/projects/client'], home, true), true);
  assert.equal(isConfidential('/work/Projects/Client/app', ['/work/projects/client'], home, false), false);
  assert.equal(isConfidential('/work/x', ['/'], home, false), true);
  assert.equal(isConfidential('/work/client/', ['/work/client/'], home, false), true);
  assert.equal(isConfidential('C:\\Work\\Client\\app', ['c:/work/client'], home, true), true);
});

test('a link names its harness unless it is Claude Code; the source survives the hop and the handler', () => {
  assert.equal(hopUrl(UUID, 4281, 'claude-code'), `http://127.0.0.1:4281/session/${UUID}`);
  assert.equal(hopUrl(UUID, 4281, 'codex'), `http://127.0.0.1:4281/session/${UUID}?source=codex`);
  assert.equal(hopUrl(UUID, 4281, 'Bad Source'), `http://127.0.0.1:4281/session/${UUID}`);
  assert.equal(handlerUri('vscode', UUID, 'codex'), `vscode://220labs.sheepfold/open?id=${UUID}&source=codex`);
  assert.equal(linkSource('?id=x&source=codex'), 'codex');
  assert.equal(linkSource('source=a%0d'), null);
  assert.deepEqual(parseSessionRef(hopUrl(UUID, 4281, 'codex')), { id: UUID, source: 'codex', whole: true });
  assert.deepEqual(parseSessionRef(handlerUri('vscode', UUID, 'codex')), { id: UUID, source: 'codex', whole: true });
});

test('server, handler and parser agree on the shortest id: 8', () => {
  assert.equal(hopId('/session/abcdef1'), null);
  assert.equal(handlerId('id=abcdef1'), null);
  assert.equal(hopId('/session/abcdef12'), 'abcdef12');
});

test('a machine name is escaped as a title is', () => {
  assert.match(formatLine({ title: 't', id: UUID, machine: 'dev`box', confidential: false, onSpacesheep: true, link: 'http://x' }), / · dev\\`box$/);
});

test('a prefix link says it could not be asked for, not that spacesheep was unreachable', () => {
  assert.equal(
    unlistedMessage('0b1c2d3e', 'unasked', null),
    "Session 0b1c2d3e is not in Sheepfold's list, and only a whole id can be asked for. Its transcript is not on this machine.",
  );
});
