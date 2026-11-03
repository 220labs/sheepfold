import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { FAMILIES, LOOKS, THEMES, allMarks, effortGlyph, markFile, markSvg, markTitle, modelFamily, modelName } from '../marks';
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
  assert.equal(modelFamily(null, 'antigravity'), 'other');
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

test('every mark: an SVG with a 24-unit box; only working turns, only needs_you has the dot', () => {
  for (const f of FAMILIES) {
    for (const l of LOOKS) {
      for (const t of THEMES) {
        const svg = markSvg(f, l, t);
        assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="16" height="16" viewBox="0 0 24 24">/);
        assert.equal(svg.includes('animateTransform'), l === 'working', `${f} ${l} ${t}`);
        assert.equal(svg.includes('<circle cx="19.6"'), l === 'needs_you', `${f} ${l} ${t}`);
        if (l === 'done') assert.ok(svg.includes('opacity=".55"') && svg.includes('fill="none"'), `${f} done is a faded outline`);
      }
    }
  }
});

test('idle and done are drawn in the theme ink, never the brand colour', () => {
  for (const t of THEMES) {
    for (const l of ['idle', 'done'] as const) {
      assert.ok(!markSvg('claude', l, t).includes('#D97757'));
      assert.ok(!markSvg('gemini', l, t).includes('url(#g)'));
    }
  }
  assert.ok(markSvg('claude', 'working', 'dark').includes('#D97757'));
  assert.notEqual(markSvg('claude', 'idle', 'light'), markSvg('claude', 'idle', 'dark'));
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
    turns: 3,
    parentId: null,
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

test('the description leads with the effort glyph for modelStyle glyph', () => {
  assert.equal(sessionDescription(mk({ effort: 'high' }), NOW, true, undefined, null, 'glyph'), '🟡 3m');
  assert.equal(sessionDescription(mk({ effort: 'high' }), NOW, false, undefined, null, 'glyph', (m) => m.slice(0, 2)), '🟡 3m ⇄ la');
  assert.equal(sessionDescription(mk(), NOW, true, undefined, null, 'glyph'), '⚪ 3m', 'no effort known: white');
  assert.equal(sessionDescription(mk({ model: null, effort: 'high' }), NOW, true, undefined, null, 'glyph'), '3m', 'no model: no glyph');
  assert.equal(sessionDescription(mk({ model: 'claude-sonnet-5-5', effort: 'xhigh' }), NOW, true, undefined, 'mB', 'glyph'), '🟧 3m @mB');
  const other = sessionDescription(mk({ model: 'gpt-5-codex', effort: 'high' }), NOW, true, undefined, null, 'glyph');
  assert.ok(/^\S.* · 3m$/.test(other) && !other.startsWith('🟡'), `a model without a Claude tier keeps its name: ${other}`);
});

test('effortGlyph: the shape is the tier, the colour the effort', () => {
  const E = ['low', 'medium', 'high', 'xhigh', 'max', null];
  const row = (model: string | null) => E.map((e) => effortGlyph(model, e));
  assert.deepEqual(row('claude-opus-5-5'), ['🔵', '🟢', '🟡', '🟠', '🔴', '⚪']);
  assert.deepEqual(row('claude-sonnet-5-5'), ['🟦', '🟩', '🟨', '🟧', '🟥', '⬜']);
  assert.deepEqual(row('claude-haiku-4-5'), row('claude-sonnet-5-5'), 'Haiku is a square too');
  assert.deepEqual(row('claude-fable-5-1'), ['💙', '💚', '💛', '🧡', '❤️', '🤍']);
  assert.deepEqual(row('gemini-2.5-pro'), row('claude-opus-5-5'), 'a non-Claude model is a circle');
  assert.deepEqual(row('gpt-5-codex'), row('claude-opus-5-5'));
  assert.deepEqual(row('something-unreadable'), row('claude-opus-5-5'));
  assert.deepEqual(row('claude-opus-5-5[1m]'), row('claude-opus-5-5'), 'a long-context id is the same tier');
  assert.equal(effortGlyph(null, 'high'), null, 'no model, no glyph');
  assert.equal(effortGlyph('<synthetic>', 'high'), null, 'a turn no model made, no glyph');
  assert.equal(effortGlyph('claude-opus-5-5', ' High '), '🟡', 'case and padding ignored');
  assert.equal(effortGlyph('claude-opus-5-5', 'ultra'), '⚪', 'an effort the table lacks is unknown');
  assert.equal(effortGlyph('claude-opus-5-5', undefined), '⚪');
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
