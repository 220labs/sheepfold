import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CIRCLE_FROM, DIAMOND_FROM, FAMILIES, LOOKS, THEMES, allMarks, restOpacity, effortGlyph, effortInModel, glyphShape, listPrice, markFile, markSvg, markTitle, modelFamily, modelName } from '../marks';
import { parseSessions, resolveModelStyle, sessionDescription, tooltipFields, Session } from '../model';

test('modelFamily: by model id, then by source', () => {
  assert.equal(modelFamily('claude-opus-5-5', 'claude-code'), 'claude');
  assert.equal(modelFamily('claude-3-5-sonnet-20241022', null), 'claude');
  assert.equal(modelFamily('sonnet', null), 'claude');
  assert.equal(modelFamily('gemini-2.5-pro', 'antigravity'), 'gemini');
  assert.equal(modelFamily('gpt-5-codex', 'codex'), 'gpt');
  assert.equal(modelFamily('o3', 'codex'), 'gpt');
  assert.equal(modelFamily('claude-sonnet-5-5', 'antigravity'), 'claude', 'the model wins over the source');
  assert.equal(modelFamily('qwen3-coder', 'codex'), 'other');
  assert.equal(modelFamily(null, 'claude-code'), 'claude');
  assert.equal(modelFamily(null, 'codex'), 'gpt');
  assert.equal(modelFamily(null, 'antigravity'), 'gemini', 'Antigravity runs Gemini unless a model says otherwise');
  assert.equal(modelFamily('gpt-6-astra', 'codex'), 'gpt');
  assert.equal(modelFamily('gemini-4-argon-medium', 'antigravity'), 'gemini');
  assert.equal(modelFamily(null, null), 'other');
});

test('modelName reads ids as people say them', () => {
  assert.equal(modelName('claude-opus-5-5'), 'Opus 5.5');
  assert.equal(modelName('claude-sonnet-5-5[1m]'), 'Sonnet 5.5 1M');
  assert.equal(modelName('claude-fable-5-1'), 'Fable 5.1');
  assert.equal(modelName('claude-haiku-4-5-20251001'), 'Haiku 4.5');
  assert.equal(modelName('claude-3-5-sonnet-20241022'), 'Sonnet 3.5');
  assert.equal(modelName('claude-opus-4'), 'Opus 4');
  assert.equal(modelName('gemini-2.5-pro'), 'Gemini 2.5 Pro');
  assert.equal(modelName('gpt-5-codex'), 'GPT-5 Codex');
  assert.equal(modelName('gpt-6-astra'), 'GPT-6 Astra');
  assert.equal(modelName('gpt-6.1-sol'), 'GPT-6.1 Sol');
  assert.equal(modelName('gemini-4-argon-medium'), 'Gemini 4 Argon', 'the level is the effort');
  assert.equal(modelName('gemini-4-argon'), 'Gemini 4 Argon');
  assert.equal(modelName('gpt-5.1-codex-mini'), 'GPT-5.1 Codex mini');
  assert.equal(modelName('o3'), 'o3');
  assert.equal(modelName('qwen3-coder'), 'qwen3-coder');
  // Vertex, Bedrock, and the turns no model made
  assert.equal(modelName('claude-sonnet-4-5@20250929'), 'Sonnet 4.5');
  assert.equal(modelName('us.anthropic.claude-sonnet-4-5-20250929-v1:0'), 'Sonnet 4.5');
  assert.equal(modelName('anthropic.claude-3-5-sonnet-20241022-v2:0'), 'Sonnet 3.5');
  assert.equal(modelName('<synthetic>'), null);
  assert.equal(modelFamily('<synthetic>', 'claude-code'), 'claude');
  assert.equal(modelFamily('us.anthropic.claude-opus-4-1-v1:0', null), 'claude');
  assert.equal(modelName(null), null);
});

test('markTitle names the family and the model once', () => {
  assert.equal(markTitle('claude-opus-5-5', 'claude-code'), 'Claude · Opus 5.5');
  assert.equal(markTitle('gemini-2.5-pro', null), 'Gemini 2.5 Pro');
  assert.equal(markTitle(null, 'claude-code'), 'Claude');
});

test('every mark: an SVG with a 24-unit box; only working turns, only needs_you has the dot and waiting the ring', () => {
  for (const f of FAMILIES) {
    for (const l of LOOKS) {
      for (const t of THEMES) {
        const svg = markSvg(f, l, t);
        assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="16" height="16" viewBox="0 0 24 24">/);
        assert.equal(svg.includes('animateTransform'), l === 'working', `${f} ${l} ${t}`);
        // needs_you a solid dot, waiting an open ring in the mark's own colour, nothing else either.
        assert.equal(svg.includes('<circle cx="19.6"'), l === 'needs_you' || l === 'waiting', `${f} ${l} ${t}`);
        if (l === 'waiting') assert.ok(svg.includes('fill="none" stroke='), `${f} ${t}: the ring is open`);
        if (l === 'idle' || l === 'done') assert.ok(svg.includes('<g opacity="'), `${f} ${l} is dimmed`);
      }
    }
  }
});

test('a mark that needs you stays full size: the dot cuts a gap instead of shrinking it', () => {
  for (const f of FAMILIES) {
    for (const t of THEMES) {
      const svg = markSvg(f, 'needs_you', t);
      assert.doesNotMatch(svg, /scale\(/, `${f} ${t}`);
      assert.ok(svg.includes('<g mask="url(#d)">'), `${f} ${t}`);
      assert.ok(svg.includes('fill="#3B82F6"'), `${f} ${t}`);
    }
  }
});

test('a row dims its glyph exactly as far as its mark, and only a resting row dims', () => {
  for (const look of ['idle', 'done'] as const) {
    assert.ok(markSvg('gpt', look, 'dark').includes(`<g opacity="${restOpacity(look)}">`), look);
  }
  assert.equal(restOpacity('working'), undefined);
  assert.equal(restOpacity('needs_you'), undefined);
});

test('no mark is ever drawn in plain ink: a white Claude burst is the sheepfold logo at 16 px', () => {
  for (const t of THEMES) {
    for (const l of LOOKS) {
      assert.ok(markSvg('claude', l, t).includes('#D97757'), `claude ${l} ${t} keeps its orange`);
      assert.ok(markSvg('gpt', l, t).includes('#10A37F'), `gpt ${l} ${t} keeps its green`);
      assert.ok(markSvg('gemini', l, t).includes('url(#g)') && markSvg('gemini', l, t).includes('<linearGradient'), `gemini ${l} ${t} keeps its gradient`);
      for (const f of FAMILIES) assert.doesNotMatch(markSvg(f, l, t), /#424242|#C5C5C5/i, `${f} ${l} ${t} has no theme ink`);
    }
  }
});

test('resting marks are told apart by how dim they are', () => {
  const dim = (svg: string) => Number(/<g opacity="([.\d]+)"/.exec(svg)?.[1]);
  assert.ok(dim(markSvg('claude', 'done', 'dark')) < dim(markSvg('claude', 'idle', 'dark')));
  assert.ok(dim(markSvg('claude', 'idle', 'dark')) < 1);
});

test('media/marks holds exactly what allMarks writes (npm run marks)', () => {
  const dir = path.join(__dirname, '..', '..', 'media', 'marks');
  const want = allMarks();
  const have = fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? fs.readdirSync(path.join(dir, e.name)).map((n) => `${e.name}/${n}`) : [e.name]))
    .filter((n) => n.endsWith('.svg'));
  assert.deepEqual(have.sort(), [...want.keys()].sort());
  for (const [name, text] of want) assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), text, `${name} is stale: npm run marks`);
  assert.equal(want.size, FAMILIES.length * LOOKS.length * THEMES.length);
  assert.ok(want.has(markFile('claude', 'needs_you', 'dark')));
});

const NOW = 1_700_000_000_000;

function mk(over: Partial<Session> = {}): Session {
  return {
    source: 'claude-code',
    sessionId: 'aaaaaaaa-0000-0000-0000-000000000001',
    machine: 'laptop',
    cwd: '~/projects/app',
    repo: 'github.com/example/app',
    branch: 'main',
    model: 'claude-opus-5-5',
    effort: null,
    title: 'Fix the thing',
    firstAsk: null,
    url: null,
    state: 'idle',
    lastAt: NOW - 3 * 60_000,
    lastTool: null,
    stale: false,
    background: null,
    outcome: null,
    turns: 3,
    parentId: null,
    startedAt: 0,
    meta: [],
    ...over,
  };
}

test('the description leads with the model name for modelStyle name', () => {
  assert.equal(sessionDescription(mk(), NOW, true, undefined, null, 'name'), 'Opus 5.5 · 3m');
  assert.equal(sessionDescription(mk(), NOW, false, undefined, null, 'name'), 'Opus 5.5 · 3m ⇄ laptop');
  assert.equal(sessionDescription(mk({ model: null }), NOW, true, undefined, null, 'name'), '3m');
  assert.equal(sessionDescription(mk(), NOW, true, undefined, null, true), 'Opus 5.5 · 3m', 'true is the old showModel');
  assert.equal(sessionDescription(mk(), NOW, true), '3m', 'off by default in the pure function');
  assert.equal(sessionDescription(mk(), NOW, true, undefined, null, 'none'), '3m');
});

test('in glyph style the description holds no model: the row draws the glyph', () => {
  assert.equal(sessionDescription(mk({ effort: 'high' }), NOW, true, undefined, null, 'glyph'), '3m');
  assert.equal(sessionDescription(mk({ effort: 'high' }), NOW, false, undefined, null, 'glyph', (m) => m.slice(0, 2)), '3m ⇄ la');
  assert.equal(sessionDescription(mk({ model: 'gpt-6-astra' }), NOW, true, undefined, null, 'glyph'), '3m', 'no long name');
  assert.equal(sessionDescription(mk({ model: 'claude-sonnet-5-5' }), NOW, true, undefined, 'mB', 'glyph'), '3m @mB');
});

test('effortGlyph: the shape is the tier, the colour the effort', () => {
  const E = ['low', 'medium', 'high', 'xhigh', 'max', null];
  const levels = (model: string) => E.map((e) => effortGlyph(model, e)?.level);
  assert.deepEqual(levels('claude-opus-5-5'), ['low', 'medium', 'high', 'xhigh', 'max', 'unknown']);
  assert.equal(effortGlyph('claude-opus-5-5', 'high')?.shape, 'circle');
  assert.equal(effortGlyph('claude-sonnet-5-5', 'high')?.shape, 'square');
  assert.equal(effortGlyph('claude-haiku-4-5', 'high')?.shape, 'square', 'Haiku is a square too');
  assert.equal(effortGlyph('claude-fable-5-1', 'high')?.shape, 'diamond');
  assert.equal(effortGlyph('gpt-5-codex', 'high')?.shape, 'circle', 'a model the price table lacks is a circle');
  assert.equal(effortGlyph('something-unreadable', 'high')?.shape, 'circle');
  assert.equal(effortGlyph('claude-opus-5-5[1m]', 'high')?.shape, 'circle', 'a long-context id is the same tier');
  assert.equal(effortGlyph(null, 'high'), null, 'no model, no glyph');
  assert.equal(effortGlyph('<synthetic>', 'high'), null, 'a turn no model made, no glyph');
  assert.equal(effortGlyph('claude-opus-5-5', ' High ')?.level, 'high', 'case and padding ignored');
  assert.equal(effortGlyph('claude-opus-5-5', 'turbo')?.level, 'unknown', 'an effort the table lacks is unknown');
  assert.equal(effortGlyph('gpt-6-astra', 'ultra')?.level, 'max', "Codex's ultra is max");
  assert.equal(effortGlyph('claude-opus-5-5', undefined)?.level, 'unknown');
});

test('the page draws every shape and every effort', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'media', 'view.css'), 'utf8');
  for (const c of ['circle', 'square', 'diamond', 'low', 'medium', 'high', 'xhigh', 'max', 'unknown']) {
    assert.ok(css.includes(`.tier.${c}`), c);
  }
});

test('the shape is the list price, so a model sits with what costs the same', () => {
  const same = (a: string, b: string) => assert.equal(glyphShape(a), glyphShape(b), `${a} and ${b}`);
  same('gpt-6-astra', 'claude-fable-5-1'); // $50 out
  same('gemini-4-argon-medium', 'claude-opus-5-5'); // $20 out
  same('gpt-6.1-sol', 'claude-sonnet-5-5'); // $10 out
  same('gpt-6-sol', 'claude-sonnet-5-5');
  same('gpt-6.1-terra', 'claude-sonnet-5-5');
  same('gpt-6-luna', 'claude-haiku-5-5');
  same('gemini-3.8-flash', 'claude-sonnet-5-5');
  same('gemini-3.1-pro-preview', 'claude-sonnet-5-5');
  assert.equal(glyphShape('claude-fable-5-1'), 'diamond');
  assert.equal(glyphShape('claude-opus-5-5'), 'circle');
  assert.equal(glyphShape('claude-sonnet-5-5'), 'square');
  assert.equal(listPrice('gemini-4-argon'), 20, 'the standing price, not the launch one');
  assert.equal(listPrice('something-unreadable'), null);
  assert.ok(DIAMOND_FROM > CIRCLE_FROM);
});

test('a Gemini id carries its effort; no other id does', () => {
  assert.equal(effortInModel('gemini-4-argon-medium'), 'medium');
  assert.equal(effortInModel('gemini-4-argon'), null);
  assert.equal(effortInModel('claude-opus-5-5'), null);
  assert.equal(effortInModel('gpt-6-high'), null);
  assert.equal(effortInModel(null), null);
});

test('modelStyle: the setting, and the old showModel while it is unset', () => {
  assert.equal(resolveModelStyle({ explicit: undefined, effective: 'glyph' }, true), 'glyph');
  assert.equal(resolveModelStyle({ explicit: undefined, effective: 'glyph' }, undefined), 'glyph');
  assert.equal(resolveModelStyle({ explicit: undefined, effective: 'glyph' }, false), 'none', 'showModel: false still hides');
  assert.equal(resolveModelStyle({ explicit: 'name', effective: 'name' }, false), 'name', 'modelStyle wins once set');
  assert.equal(resolveModelStyle({ explicit: 'none', effective: 'none' }, true), 'none');
  assert.equal(resolveModelStyle({ explicit: 'bogus', effective: 'bogus' }, true), 'glyph', 'unknown: the default');
});

test('the CLI record may carry an effort', () => {
  const one = (extra: object) =>
    parseSessions(JSON.stringify({ sessions: [{ session_id: 'a', state: 'idle', ...extra }] })).sessions[0];
  assert.equal(one({ effort: 'max' }).effort, 'max');
  assert.equal(one({}).effort, null);
  assert.equal(one({ effort: 5 }).effort, null);
});

test('the tooltip names the model and keeps its id', () => {
  const model = tooltipFields(mk()).find((f) => f[0] === 'Model');
  assert.deepEqual(model, ['Model', 'Opus 5.5 (claude-opus-5-5)']);
  assert.deepEqual(tooltipFields(mk({ model: 'o3' })).find((f) => f[0] === 'Model'), ['Model', 'o3']);
  assert.equal(tooltipFields(mk()).find((f) => f[0] === 'Effort'), undefined, 'unknown effort is left out');
  assert.deepEqual(tooltipFields(mk({ effort: 'high' })).find((f) => f[0] === 'Effort'), ['Effort', 'high']);
});
