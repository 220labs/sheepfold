// The model marks: a session row's icon is the mark of the model it runs, drawn by the session's
// state — in colour and turning while it works, in colour and still with a dot while it needs
// you, in the theme's ink while idle, outlined and faded once done. Pure: never imports `vscode`.
// The SVGs are generated into media/marks/ (`npm run marks`) and a test keeps them in step.
//
// The Claude and Gemini glyphs are Simple Icons' (simpleicons.org, CC0 data; the marks remain
// their owners' trademarks and only name the model a session runs). Simple Icons carries no
// OpenAI mark, and none is drawn here: GPT and Codex sessions get a plain hexagon in their own
// colour, and any other model a ring.

import type { State } from './model';

export type Family = 'claude' | 'gemini' | 'gpt' | 'other';
export type Theme = 'light' | 'dark';

export const FAMILIES: readonly Family[] = ['claude', 'gemini', 'gpt', 'other'];
export const LOOKS: readonly State[] = ['working', 'needs_you', 'idle', 'done'];
export const THEMES: readonly Theme[] = ['light', 'dark'];

const FAMILY_NAME: Record<Family, string> = { claude: 'Claude', gemini: 'Gemini', gpt: 'GPT', other: 'Model' };

/** Whose mark a session wears: its model's family, else what its source runs by default. */
export function modelFamily(model: string | null, source: string | null): Family {
  const m = (realModel(model) ?? '').toLowerCase();
  if (/claude|opus|sonnet|haiku|fable/.test(m)) return 'claude';
  if (/gemini/.test(m)) return 'gemini';
  if (/^(gpt|o\d|codex|chatgpt)|codex/.test(m)) return 'gpt';
  if (m) return 'other';
  if (source === 'claude-code') return 'claude';
  if (source === 'codex') return 'gpt';
  return 'other';
}

/** The model id, or null for none: Claude Code writes `<synthetic>` for turns no model made. */
function realModel(model: string | null): string | null {
  return model && !/^<.*>$/.test(model.trim()) ? model : null;
}

const CLAUDE_TIERS = ['opus', 'sonnet', 'haiku', 'fable'];

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

/**
 * A model id as people say it: `claude-opus-5-5` → `Opus 5.5`, `claude-3-5-sonnet-20241022` →
 * `Sonnet 3.5`, `claude-sonnet-5-5[1m]` → `Sonnet 5.5 1M`, `gemini-2.5-pro` → `Gemini 2.5 Pro`,
 * `gpt-5-codex` → `GPT-5 Codex`. An id it cannot read comes back as given; none, null.
 */
export function modelName(model: string | null): string | null {
  model = realModel(model);
  if (!model) return null;
  let id = model
    .trim()
    // Bedrock's `us.anthropic.claude-…-v1:0` and Vertex's `claude-…@20250929`: the same model.
    .replace(/^([a-z]{2,4}\.)?anthropic\./i, '')
    .replace(/-v\d+(:\d+)?$/i, '')
    .replace(/@\d{8}$/, '');
  const long = /\[1m\]$/i.test(id);
  id = id.replace(/\[1m\]$/i, '');
  const suffix = long ? ' 1M' : '';
  const parts = id.toLowerCase().split('-').filter((p) => p !== '' && !/^\d{8}$/.test(p) && p !== 'latest');
  if (parts[0] === 'claude') {
    const tier = parts.find((p) => CLAUDE_TIERS.includes(p));
    const nums = parts.filter((p) => /^\d+$/.test(p));
    if (tier) return `${cap(tier)}${nums.length ? ' ' + nums.slice(0, 2).join('.') : ''}${suffix}`;
    return `Claude${nums.length ? ' ' + nums.slice(0, 2).join('.') : ''}${suffix}`;
  }
  if (parts[0] === 'gemini') {
    return ['Gemini', ...parts.slice(1).map((p) => (/^[\d.]+$/.test(p) ? p : cap(p)))].join(' ') + suffix;
  }
  if (parts[0] === 'gpt' && parts.length > 1) {
    return [`GPT-${parts[1]}`, ...parts.slice(2).map((p) => (p === 'mini' || p === 'nano' ? p : cap(p)))].join(' ') + suffix;
  }
  return model;
}

/** A tier's shape in the effort glyph: Opus a circle, Sonnet and Haiku a square, Fable a heart. */
export type GlyphShape = 'circle' | 'square' | 'heart';
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'unknown';

/**
 * The one table behind a row's glyph (`sheepfold.modelStyle: glyph`): the shape says the tier, the
 * colour says the effort. Retune here: one table, nothing else names an emoji.
 */
export const EFFORT_GLYPHS: Record<EffortLevel, Record<GlyphShape, string>> = {
  low: { circle: '🔵', square: '🟦', heart: '💙' },
  medium: { circle: '🟢', square: '🟩', heart: '💚' },
  high: { circle: '🟡', square: '🟨', heart: '💛' },
  xhigh: { circle: '🟠', square: '🟧', heart: '🧡' },
  max: { circle: '🔴', square: '🟥', heart: '❤️' },
  unknown: { circle: '⚪', square: '⬜', heart: '🤍' },
};

/** The shape a model's tier draws: any model that is not Sonnet, Haiku or Fable is a circle. */
export function glyphShape(model: string | null): GlyphShape {
  const m = (realModel(model) ?? '').toLowerCase();
  if (/sonnet|haiku/.test(m)) return 'square';
  if (/fable/.test(m)) return 'heart';
  return 'circle';
}

/**
 * Whether a model is one of Claude's tiers, which the glyph's shape draws. Any other model
 * (Codex, Gemini, …) gets its name on the row instead: a white circle would say nothing.
 */
export function hasClaudeTier(model: string | null): boolean {
  return /claude|opus|sonnet|haiku|fable/.test((realModel(model) ?? '').toLowerCase());
}

/** An effort word as the table keys it; anything unreadable is `unknown`. */
export function effortLevel(effort: string | null | undefined): EffortLevel {
  const e = typeof effort === 'string' ? effort.trim().toLowerCase() : '';
  return e === 'low' || e === 'medium' || e === 'high' || e === 'xhigh' || e === 'max' ? e : 'unknown';
}

/**
 * One emoji for a session row: shape = the model's tier, colour = the session's effort.
 * `🟡` is Opus at high effort, `🟨` Sonnet, `💛` Fable. No model at all, no glyph (null).
 */
export function effortGlyph(model: string | null, effort: string | null | undefined): string | null {
  if (!realModel(model)) return null;
  return EFFORT_GLYPHS[effortLevel(effort)][glyphShape(model)];
}

/**
 * A mark's file under media/marks/; `look` is the row's `iconState`. One folder per family, so a
 * file's name is the look and theme alone.
 */
export function markFile(family: Family, look: State, theme: Theme): string {
  return `${family}/${look}-${theme}.svg`;
}

/** The tooltip's words for a mark: `Claude · Opus 5.5`, or the family alone. */
export function markTitle(model: string | null, source: string | null): string {
  const family = FAMILY_NAME[modelFamily(model, source)];
  const name = modelName(model);
  return name && !name.startsWith(family) ? `${family} · ${name}` : (name ?? family);
}

// ---------------------------------------------------------------------------------------------
// Drawing. A 24-unit box; VS Code draws tree icons at 16 px.

const CLAUDE_PATH =
  'm4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z';
const GEMINI_PATH =
  'M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81';
const HEX = 'M12 2.6 20.14 7.3v9.4L12 21.4 3.86 16.7V7.3Z';

// VS Code's own colours for the default themes: icon.foreground and editorWarning.foreground.
const INK: Record<Theme, string> = { light: '#424242', dark: '#C5C5C5' };
const WARN: Record<Theme, string> = { light: '#BF8803', dark: '#CCA700' };
const OTHER: Record<Theme, string> = { light: '#007ACC', dark: '#3794FF' };
const CLAUDE_ORANGE = '#D97757';
const GPT_GREEN = '#10A37F';

/** The glyph, filled with `paint` (a colour or `url(#g)`), or outlined with it when `line`. */
function glyph(family: Family, paint: string, line: boolean): string {
  const fill = line ? `fill="none" stroke="${paint}" stroke-width="1.5" stroke-linejoin="round"` : `fill="${paint}"`;
  switch (family) {
    case 'claude':
      return line
        ? `<path d="${CLAUDE_PATH}" fill="none" stroke="${paint}" stroke-width="1.1" stroke-linejoin="round"/>`
        : `<path d="${CLAUDE_PATH}" ${fill}/>`;
    case 'gemini':
      return `<path d="${GEMINI_PATH}" ${fill}/>`;
    case 'gpt':
      // A hexagon ring; outlined, a single line.
      return line
        ? `<path d="${HEX}" ${fill}/>`
        : `<path d="${HEX}" fill="none" stroke="${paint}" stroke-width="3.2" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.4" fill="${paint}"/>`;
    case 'other':
      return line
        ? `<circle cx="12" cy="12" r="8.6" ${fill}/>`
        : `<circle cx="12" cy="12" r="8.2" fill="none" stroke="${paint}" stroke-width="3.2"/><circle cx="12" cy="12" r="2.4" fill="${paint}"/>`;
  }
}

function brand(family: Family, theme: Theme): { paint: string; defs: string } {
  switch (family) {
    case 'claude':
      return { paint: CLAUDE_ORANGE, defs: '' };
    case 'gemini':
      return {
        paint: 'url(#g)',
        defs: '<defs><linearGradient id="g" x1="0" y1="24" x2="24" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#1C7DFF"/><stop offset=".52" stop-color="#9168C0"/><stop offset="1" stop-color="#E2788F"/></linearGradient></defs>',
      };
    case 'gpt':
      return { paint: GPT_GREEN, defs: '' };
    case 'other':
      return { paint: OTHER[theme], defs: '' };
  }
}

/** One mark as an SVG file's text. */
export function markSvg(family: Family, look: State, theme: Theme): string {
  const open = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24">';
  const { paint, defs } = brand(family, theme);
  let body: string;
  switch (look) {
    case 'working':
      // One turn every 2.4 s. SMIL rather than CSS: it runs in an SVG drawn as an image, which is
      // how VS Code draws a tree icon, and needs no style block.
      body = `${defs}<g>${glyph(family, paint, false)}<animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="2.4s" repeatCount="indefinite"/></g>`;
      break;
    case 'needs_you':
      // The mark held still, a little smaller, with the theme's warning dot where it can be seen.
      body = `${defs}<g transform="translate(0 4) scale(.83)">${glyph(family, paint, false)}</g><circle cx="19.6" cy="4.4" r="4.4" fill="${WARN[theme]}"/>`;
      break;
    case 'idle':
      body = glyph(family, INK[theme], false);
      break;
    case 'done':
      body = `<g opacity=".55">${glyph(family, INK[theme], true)}</g>`;
      break;
  }
  return `${open}${body}</svg>\n`;
}

/** Every mark file: name → text. */
export function allMarks(): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of FAMILIES) for (const l of LOOKS) for (const t of THEMES) out.set(markFile(f, l, t), markSvg(f, l, t));
  return out;
}
