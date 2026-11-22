import { after, test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CliDeps, main, parseArgs } from '../linkCli';

const LISTED = '0b1c2d3e-4f50-4617-8899-aabbccddeeff';
const OLD = '11111111-2222-4333-8444-555555555555';
const LOCAL = '77777777-0000-4000-8000-000000000001';
const HIDDEN = '88888888-0000-4000-8000-000000000002';

function row(id: string, extra: object = {}) {
  return { source: 'claude-code', session_id: id, machine: 'server', cwd: '/work/app', title: 'Fix the build', state: 'idle', last_at: 1, ...extra };
}

const homes: string[] = [];
after(() => homes.forEach((h) => fs.rmSync(h, { recursive: true, force: true })));

/** A temp home with a Claude Code config holding these transcripts: id → [cwd, lines]. */
function home(transcripts: Record<string, [string, object[]]>): string {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'sheepfold-link-'));
  homes.push(h);
  for (const [id, [cwd, lines]] of Object.entries(transcripts)) {
    const dir = path.join(h, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify({ cwd, ...l })).join('\n') + '\n');
  }
  return h;
}

async function run(argv: string[], o: { list?: object[]; get?: Record<string, object>; fail?: boolean; getFails?: boolean; home?: string; env?: NodeJS.ProcessEnv } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: string[][] = [];
  const deps: CliDeps = {
    run: async (args) => {
      calls.push(args);
      if (o.fail) throw Object.assign(new Error('spawn spacesheep ENOENT'), { code: 'ENOENT' });
      if (args[1] === 'list') return JSON.stringify({ sessions: args.includes('--source') ? [] : o.list ?? [] });
      if (o.getFails) throw new Error('timed out');
      const hit = o.get?.[`${args[4]}:${args[2]}`];
      return JSON.stringify(hit ? { session: hit } : { error: 'Session not found.' });
    },
    env: { HOME: o.home ?? '/nowhere', ...o.env },
    home: o.home ?? '/nowhere',
    hostname: 'laptop.local',
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  };
  const code = await main(argv, deps);
  return { code, out, err, calls };
}

test('a listed session: its title, a hop link, its short id and machine', async () => {
  const r = await run(['0b1c2d3e'], { list: [row(LISTED)] });
  assert.equal(r.code, 0);
  assert.deepEqual(r.out, [`[Fix the build](http://127.0.0.1:4281/session/${LISTED}) · 0b1c2d3e · server`]);
});

test('--page links the spacesheep page; --port moves the hop', async () => {
  assert.deepEqual((await run([LISTED, '--page'], { list: [row(LISTED)] })).out, [
    `[Fix the build](https://spacesheep.dev/sessions/claude-code/${LISTED}) · 0b1c2d3e · server`,
  ]);
  assert.deepEqual((await run([LISTED, '--port', '5000'], { list: [row(LISTED)] })).out, [
    `[Fix the build](http://127.0.0.1:5000/session/${LISTED}) · 0b1c2d3e · server`,
  ]);
});

test('no id: the session running this', async () => {
  const r = await run([], { list: [row(LISTED)], env: { CLAUDE_CODE_SESSION_ID: LISTED } });
  assert.equal(r.out.length, 1);
  assert.ok(r.out[0].startsWith('[Fix the build]'));
});

test('a whole id older than the list: asked for by itself', async () => {
  const r = await run([OLD], { list: [], get: { [`claude-code:${OLD}`]: row(OLD, { title: 'Old one', machine: 'desk' }) } });
  assert.deepEqual(r.out, [`[Old one](http://127.0.0.1:4281/session/${OLD}) · 11111111 · desk`]);
  assert.ok(r.calls.some((c) => c[1] === 'get' && c[2] === OLD));
});

test('not on spacesheep: the transcript\'s name, else its first prompt, on this machine', async () => {
  const h = home({
    [LOCAL]: ['/work/app', [{ type: 'user', message: { content: 'Please  fix\nthe tests' } }]],
    [OLD]: ['/work/app', [{ type: 'custom-title', customTitle: 'renamed' }, { type: 'user', message: { content: 'x' } }]],
  });
  const r = await run([LOCAL.slice(0, 8), OLD], { home: h, env: { SHEEPFOLD_CONFIDENTIAL: 'none' } });
  assert.deepEqual(r.out, [
    `[Please fix the tests](http://127.0.0.1:4281/session/${LOCAL}) · 77777777 · laptop · not on spacesheep`,
    `[renamed](http://127.0.0.1:4281/session/${OLD}) · 11111111 · laptop · not on spacesheep`,
  ]);
});

test('a confidential scope: its title never printed, from spacesheep or a transcript', async () => {
  const h = home({ [HIDDEN]: ['/work/client/app', [{ type: 'user', message: { content: 'the client plan' } }]] });
  const r = await run([HIDDEN, LISTED, '--confidential', '/work/client'], {
    home: h,
    list: [row(LISTED, { cwd: '/work/client/web', title: 'Client launch' })],
  });
  assert.deepEqual(r.out, [
    `[(confidential scope)](http://127.0.0.1:4281/session/${HIDDEN}) · 88888888 · laptop · not on spacesheep`,
    `[(confidential scope)](http://127.0.0.1:4281/session/${LISTED}) · 0b1c2d3e · server`,
  ]);
  const env = await run([HIDDEN], { home: h, env: { SHEEPFOLD_CONFIDENTIAL: ['/elsewhere', '/work/client'].join(path.delimiter) } });
  assert.ok(env.out[0].startsWith('[(confidential scope)]'));
  assert.ok(!JSON.stringify([r, env]).includes('client plan'));
});

test('spacesheep unreachable: transcripts still answer, and the line says spacesheep was not asked', async () => {
  const h = home({ [LOCAL]: ['/work/app', [{ type: 'user', message: { content: 'hello' } }]] });
  const r = await run([LOCAL], { home: h, fail: true, env: { SHEEPFOLD_CONFIDENTIAL: 'none' } });
  assert.equal(r.code, 0);
  assert.deepEqual(r.out, [`[hello](http://127.0.0.1:4281/session/${LOCAL}) · 77777777 · laptop · spacesheep not reached`]);
  assert.match(r.err[0], /spacesheep not reached/);
});

test('found nowhere: a whole id still gets a line; a prefix, an ambiguous one or junk an error', async () => {
  const r = await run([OLD, 'deadbeef', '0b1c2d3e', 'not an id'], { list: [row(LISTED), row('0b1c2d3e-0000-4000-8000-000000000000')] });
  assert.equal(r.code, 1);
  assert.deepEqual(r.out, [`[11111111](http://127.0.0.1:4281/session/${OLD}) · 11111111 · unknown machine · not on spacesheep`]);
  assert.equal(r.err.length, 3);
  assert.match(r.err[0], /no session starts with deadbeef/);
  assert.match(r.err[1], /names 2 sessions/);
  assert.match(r.err[2], /not a session id/);
});

test('arguments: help, bad options, a bad port, nothing to name', () => {
  assert.deepEqual(parseArgs(['--help'], {}), { help: true });
  assert.deepEqual(parseArgs(['--nope'], {}), { error: 'unknown option --nope' });
  assert.deepEqual(parseArgs(['x', '--port', '0'], {}), { error: 'not a port: 0' });
  assert.deepEqual(parseArgs(['--confidential'], {}), { error: '--confidential needs a value' });
  assert.deepEqual(parseArgs([], {}), { error: 'no session named, and $CLAUDE_CODE_SESSION_ID is not set' });
  const o = parseArgs(['a'], { SHEEPFOLD_LINK_PORT: '6000', SHEEPFOLD_CLI: '/x/spacesheep' });
  assert.ok('port' in o && o.port === 6000 && o.cli === '/x/spacesheep');
});

test('no confidential folders named at all: a title only a transcript gives is not printed', async () => {
  const h = home({ [HIDDEN]: ['/work/client/app', [{ type: 'user', message: { content: 'the client plan' } }]] });
  const unset = await run([HIDDEN], { home: h });
  assert.deepEqual(unset.out, [`[(confidential scope)](http://127.0.0.1:4281/session/${HIDDEN}) · 88888888 · laptop · not on spacesheep`]);
  // A listed row from this machine with no title of its own: the same.
  const listed = await run([HIDDEN], { home: h, list: [row(HIDDEN, { machine: 'laptop', title: null, cwd: '/work/client/app' })] });
  assert.ok(listed.out[0].startsWith('[(confidential scope)]'), listed.out[0]);
  // A title spacesheep gives is printed: spacesheep has it already.
  assert.ok((await run([LISTED], { list: [row(LISTED)] })).out[0].startsWith('[Fix the build]'));
  assert.ok(!JSON.stringify([unset, listed]).includes('client plan'));
});

test('a prefix found in a transcript is asked for by its whole id; spacesheep\'s title wins', async () => {
  const h = home({ [OLD]: ['/work/app', [{ type: 'user', message: { content: 'local prompt' } }]] });
  const r = await run([OLD.slice(0, 8)], { home: h, get: { [`claude-code:${OLD}`]: row(OLD, { title: 'Spacesheep title', machine: 'laptop' }) } });
  assert.deepEqual(r.out, [`[Spacesheep title](http://127.0.0.1:4281/session/${OLD}) · 11111111 · laptop`]);
});

test('a lookup that fails is not "not on spacesheep"', async () => {
  const r = await run([OLD], { getFails: true });
  assert.deepEqual(r.out, [`[11111111](http://127.0.0.1:4281/session/${OLD}) · 11111111 · unknown machine · spacesheep not reached`]);
  assert.match(r.err[0], /did not answer for 11111111 \(timed out\)/);
});

test('a codex row links with its source; a codex ref never takes a Claude transcript', async () => {
  const r = await run([LISTED], { list: [row(LISTED, { source: 'codex' })] });
  assert.deepEqual(r.out, [`[Fix the build](http://127.0.0.1:4281/session/${LISTED}?source=codex) · 0b1c2d3e · server`]);
  const h = home({ [LOCAL]: ['/work/app', [{ type: 'user', message: { content: 'claude prompt' } }]] });
  const c = await run([`codex:${LOCAL.slice(0, 8)}`], { home: h, env: { SHEEPFOLD_CONFIDENTIAL: 'none' } });
  assert.equal(c.code, 1);
  assert.deepEqual(c.out, []);
});

test('a transcript file whose name is no id is never taken for a session', async () => {
  const h = home({ [LOCAL]: ['/work/app', [{ type: 'user', message: { content: 'x' } }]] });
  const dir = path.join(h, '.claude', 'projects', '-work-app');
  fs.writeFileSync(path.join(dir, '77777777&calc.jsonl'), '{}\n');
  const r = await run(['77777777'], { home: h, env: { SHEEPFOLD_CONFIDENTIAL: 'none' } });
  assert.equal(r.code, 0);
  assert.ok(!r.calls.flat().some((a) => a.includes('&')), JSON.stringify(r.calls));
  assert.ok(r.out[0].includes(`/session/${LOCAL}`));
});

test('a relative confidential folder is the caller\'s; a prefix error says when spacesheep was not reached', async () => {
  const o = parseArgs(['x', '--confidential', 'client'], {});
  assert.ok('confidential' in o && o.confidential[0] === path.resolve('client'));
  const r = await run(['abcdef12'], { fail: true });
  assert.match(r.err[1], /no transcript here starts with abcdef12, and spacesheep was not reached/);
});

test('an empty or delimiter-only SHEEPFOLD_CONFIDENTIAL hides a transcript-only title (fails closed)', async () => {
  const h = home({ [LOCAL]: ['/work/app', [{ type: 'user', message: { content: 'secret plan' } }]] });
  for (const value of ['', path.delimiter, ' ']) {
    const r = await run([LOCAL], { home: h, env: { SHEEPFOLD_CONFIDENTIAL: value } });
    assert.equal(r.code, 0);
    assert.ok(!r.out[0].includes('secret plan'), `${JSON.stringify(value)}: ${r.out[0]}`);
    assert.ok(r.out[0].includes('(confidential scope)'), r.out[0]);
  }
  const p = parseArgs(['x'], { SHEEPFOLD_CONFIDENTIAL: '' });
  assert.ok('confidentialSet' in p && p.confidentialSet === false);
  assert.deepEqual(parseArgs(['x', '--confidential', ''], {}), { error: '--confidential needs a folder' });
  const n = parseArgs(['x'], { SHEEPFOLD_CONFIDENTIAL: 'none' });
  assert.ok('confidentialSet' in n && n.confidentialSet === true && n.confidential.length === 0);
});

test('a whole codex id is asked of spacesheep with its source, and its link keeps it', async () => {
  const found = await run([`codex:${OLD}`], { get: { [`codex:${OLD}`]: row(OLD, { source: 'codex', title: 'Codex work' }) } });
  assert.deepEqual(found.out, [`[Codex work](http://127.0.0.1:4281/session/${OLD}?source=codex) · 11111111 · server`]);
  const missing = await run([`codex:${OLD}`]);
  assert.equal(missing.code, 0);
  assert.ok(missing.out[0].includes(`/session/${OLD}?source=codex`), missing.out[0]);
  assert.ok(missing.out[0].endsWith('not on spacesheep'), missing.out[0]);
});

test('a Claude transcript here is asked of claude-code alone', async () => {
  const h = home({ [LOCAL]: ['/work/app', [{ type: 'user', message: { content: 'x' } }]] });
  const r = await run([LOCAL], { home: h, env: { SHEEPFOLD_CONFIDENTIAL: 'none' } });
  const gets = r.calls.filter((a) => a[1] === 'get');
  assert.equal(gets.length, 1, JSON.stringify(gets));
  assert.ok(gets[0].includes('claude-code'), JSON.stringify(gets));
});
