import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Connection, readFailure, triedLine } from '../connection';
import { GAIT_MAX_MS, GAIT_MIN_MS, MOVES, MOVE_SHARE, gait } from '../marks';
import { welcomeFor } from '../view';

const T = 1_700_000_000_000;
const net = readFailure('✗ fetch failed');

function failing(times: number, gapMs = 1000): Connection {
  const c = new Connection();
  c.succeeded(T);
  for (let i = 0; i < times; i++) c.failed(net, T + i * gapMs);
  return c;
}

test('a failure is read from the words the CLI really prints, cross and all', () => {
  assert.deepEqual(readFailure('✗ fetch failed'), { kind: 'network', reason: 'fetch failed' });
  assert.equal(readFailure('not signed in — run `spacesheep login` first').kind, 'auth');
  assert.equal(readFailure('anything at all', 3).kind, 'auth', "the CLI's exit code for EAUTH");
  assert.equal(readFailure('HTTP 503').kind, 'network');
  assert.equal(readFailure('Unexpected token < in JSON').kind, 'other');
});

test("a proxy's 401 is the network, as the CLI's exit code says, whatever number the words hold", () => {
  const proxy = 'got HTTP 401 from https://example.com/mcp, but not from spacesheep — something between this machine and the server (a proxy or a network allowlist) refused the request';
  assert.equal(readFailure(proxy, 1).kind, 'network');
  assert.notEqual(readFailure('server answered 403: not on this plan', 1).kind, 'auth');
});

test('a run killed for taking too long is the network, and says so in words', () => {
  const f = readFailure('Command failed: spacesheep sessions list', null, true);
  assert.equal(f.kind, 'network');
  assert.doesNotMatch(f.reason, /Command failed/);
});

test('nothing shows before the first answer, and one failure shows nothing', () => {
  assert.equal(new Connection().link, 'unknown');
  assert.equal(failing(0).link, 'online');
  assert.equal(failing(1).link, 'online', 'a blip stays online');
  assert.equal(failing(1).noticed, false);
});

test('reconnecting from the second failure, offline from the fourth', () => {
  assert.equal(failing(2).link, 'reconnecting');
  assert.equal(failing(3).link, 'reconnecting');
  assert.equal(failing(4).link, 'offline');
});

test('slow failures reach offline by the clock: a 20 s timeout never gets to four quickly', () => {
  assert.equal(failing(3, 30_000).link, 'offline');
});

test('one good run brings it straight back, however long it was out', () => {
  const c = failing(9);
  c.succeeded(T + 60_000);
  assert.equal(c.link, 'online');
  assert.equal(c.failing, false);
  assert.equal(c.staleLine(T + 60_000), null);
});

test('a link that flaps between good and bad runs never leaves online', () => {
  const c = new Connection();
  c.succeeded(T);
  for (let i = 1; i < 20; i++) {
    c.failed(net, T + i * 1000);
    assert.equal(c.link, 'online');
    c.succeeded(T + i * 1000 + 500);
    assert.equal(c.link, 'online');
  }
});

test('a signed-out CLI is offline as soon as it is noticed: no retry will mend it', () => {
  const c = new Connection();
  const auth = readFailure('not signed in');
  c.failed(auth, T);
  c.failed(auth, T + 1000);
  assert.equal(c.link, 'offline');
  assert.match(c.title, /Not signed in/);
  assert.equal(c.retrySeconds(20), 20, 'and it waits the normal interval');
});

test('a first failure is retried fast even signed out: the view is blank until a second', () => {
  const c = new Connection();
  c.failed(readFailure('not signed in'), T);
  assert.equal(c.retrySeconds(20), 3);
});

test('a machine that slept through a failure streak starts the offline clock again', () => {
  const c = failing(1);
  c.failed(net, T + 8 * 3600_000);
  assert.equal(c.link, 'reconnecting');
});

test('retries come quickly at first, then at the normal pace, never slower than it', () => {
  assert.equal(failing(0).retrySeconds(20), 20);
  assert.deepEqual([1, 2, 3, 4, 9].map((n) => failing(n).retrySeconds(20)), [3, 5, 10, 20, 20]);
  assert.equal(failing(1).retrySeconds(2), 2);
});

test('rows going stale say when they were last heard, and only once offline', () => {
  assert.equal(failing(3).staleLine(T), null);
  assert.equal(failing(4).staleLine(T + 5 * 60_000), 'Last heard 5m ago');
  assert.equal(failing(4).staleLine(T), 'Last heard just now');
});

test('a restored list dates the rows but proves no link', () => {
  const c = new Connection();
  c.restored(T);
  assert.equal(c.link, 'unknown');
  assert.equal(c.everConnected, false);
  assert.equal(c.stale, true);
  assert.equal(c.staleLine(T + 3 * 86_400_000), 'Last heard 3d ago', 'from the first moment, not once offline');
  for (let i = 0; i < 4; i++) c.failed(net, T + i);
  assert.equal(c.staleLine(T + 2 * 60_000), 'Last heard 2m ago');
});

test('one good run ends a restored list', () => {
  const c = new Connection();
  c.restored(T);
  c.succeeded(T + 1000);
  assert.equal(c.fromCopy, false);
  assert.equal(c.stale, false);
  assert.equal(c.everConnected, true);
});

test('the error screen fits the failure, and each offers a retry', () => {
  const network = welcomeFor('error', net);
  assert.equal(network?.title, 'The fold is out of earshot');
  assert.equal(network?.detail, 'fetch failed');
  assert.match(welcomeFor('error', readFailure('not signed in'))?.text[0] ?? '', /spacesheep login/);
  assert.equal(welcomeFor('error', readFailure('boom'))?.detail, 'boom');
  for (const f of [net, readFailure('not signed in'), readFailure('boom'), null]) {
    assert.ok(welcomeFor('error', f)?.actions.some((a) => a.action === 'refresh'));
  }
});

// ---------------------------------------------------------------------------------------------
// Gaits. The CSS is the drawing, so these read it rather than restate it.

const css = fs.readFileSync(path.join(__dirname, '..', '..', 'media', 'view.css'), 'utf8');

function keyframes(move: string): Array<{ at: number; deg: number }> {
  const block = new RegExp(`@keyframes mark-${move} \\{([\\s\\S]*?)\\n\\}`).exec(css)?.[1] ?? '';
  const frames: Array<{ at: number; deg: number }> = [];
  for (const m of block.matchAll(/^\s*([\d%, ]+)\{ transform: rotate\((-?\d+)deg\)/gm)) {
    for (const at of m[1].split(',')) frames.push({ at: parseFloat(at), deg: Number(m[2]) });
  }
  return frames;
}

test('every move has its keyframes and a rule that picks them', () => {
  for (const move of MOVES) {
    assert.ok(keyframes(move).length >= 3, `@keyframes mark-${move}`);
    assert.ok(css.includes(`.mark.moving.${move} { animation-name: mark-${move}; }`), move);
  }
});

test('every move rests upright: it starts at 0 and holds a whole number of turns to the end', () => {
  for (const move of MOVES) {
    const f = keyframes(move);
    const [rest, end] = f.slice(-2);
    assert.equal(f[0].deg, 0, move);
    assert.equal(end.at, 100, move);
    assert.equal(rest.deg, end.deg, `${move} holds still through its rest`);
    assert.equal(Math.abs(end.deg) % 360, 0, `${move} lands upright`);
  }
});

test('no rest outlasts three seconds, so a working mark is always caught moving', () => {
  for (const move of MOVES) {
    const moving = keyframes(move).slice(-2)[0].at / 100;
    assert.ok(moving >= MOVE_SHARE, `${move} fills ${moving}`);
  }
  assert.ok(GAIT_MAX_MS * (1 - MOVE_SHARE) < 3000);
});

test('a gait is fixed by the id, and sessions do not march together', () => {
  assert.deepEqual(gait('a-session'), gait('a-session'));
  const gaits = Array.from({ length: 200 }, (_, i) => gait(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`));
  for (const g of gaits) {
    assert.ok(g.periodMs >= GAIT_MIN_MS && g.periodMs <= GAIT_MAX_MS, String(g.periodMs));
    assert.ok(g.offsetMs >= 0 && g.offsetMs < g.periodMs);
  }
  assert.equal(new Set(gaits.map((g) => g.move)).size, MOVES.length, 'every move is used');
  assert.ok(new Set(gaits.map((g) => g.periodMs)).size >= 12, 'periods spread, so marks drift apart');
});

test('the status row is always there and the indicator keeps its slot, so no state moves the view', () => {
  assert.doesNotMatch(css, /\.line:empty|\.status:empty/);
  assert.match(css, /\.link\.unknown \{ visibility: hidden; \}/);
  assert.doesNotMatch(css, /\.link\.[a-z]+[^{]*\{[^}]*display: none/);
});

test('the indicator is bars coloured by state, from the theme, and offline is also cut', () => {
  const rules = [...css.matchAll(/^\.(link|bars)[^{]*\{[^}]*\}/gm)].map((m) => m[0]).join('\n');
  assert.doesNotMatch(rules, /border-radius: 50%/, 'bars, never a dot: a dot reads as a row mark');
  const colours = ['online', 'reconnecting', 'checking', 'offline'].map(
    (state) => new RegExp(`\\.link\\.${state} \\{ color: var\\((--vscode-charts-[a-z]+)`).exec(css)?.[1],
  );
  assert.ok(colours.every(Boolean), String(colours));
  assert.equal(new Set(colours).size, 4, 'four states, four colours');
  assert.match(css, /\.link\.offline \.bars \.cut \{ visibility: visible; \}/, 'not by colour alone');
});

test('one green among the rows\' marks: the effort glyph wears the mark of GPT', () => {
  const green = /const GPT_GREEN = '(#[0-9A-Fa-f]{6})'/.exec(fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'marks.ts'), 'utf8'))?.[1];
  assert.ok(green);
  assert.ok(css.includes(`.tier.medium { --effort: ${green}; }`));
});

test('motion stays out of layout, and reduced motion stops it', () => {
  const moves = [...css.matchAll(/@keyframes mark-[\s\S]*?\n\}/g)].map((m) => m[0]).join('\n');
  assert.doesNotMatch(moves, /(^|\s)(left|top|margin|width|height|padding)\s*:/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\.mark\.moving/);
  assert.match(css, /body\.vscode-reduce-motion \.mark\.moving/);
});

test("a failed retry's line says when and what came back, never 'yesterday ago', and goes once the link answers", () => {
  const c = failing(1);
  assert.equal(triedLine(T, c, T), 'Tried just now: fetch failed');
  assert.equal(triedLine(T, c, T + 30 * 60_000), 'Tried 30m ago: fetch failed');
  assert.equal(triedLine(T, c, T + 30 * 60 * 60_000), 'Tried yesterday: fetch failed');
  assert.equal(triedLine(null, c, T), null);
  c.succeeded(T + 2000);
  assert.equal(triedLine(T, c, T + 3000), null);
});
