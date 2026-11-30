// The model marks: a session row's icon is the mark of the model it runs, drawn by the session's
// state — in full colour and turning while it works, in full colour and still with a dot while it
// needs you, in its colour dimmed while idle, fainter still once done. Pure: never imports
// `vscode`. The SVGs are generated into media/marks/ (`npm run marks`) and a test keeps them in
// step.
//
// A mark keeps its colour in every state, and that is load-bearing. Sheepfold's own logo was
// drawn after Claude's burst (docs/branding-2026-10-10.md), so a Claude mark in the theme's ink
// is, at 16 px, the logo: reported twice as "the sheepfold logo instead of Claude" with nothing
// wrong in any file. A test holds it.
//
// The Claude and Gemini glyphs are Simple Icons' (simpleicons.org, CC0 data), the OpenAI one
// lobehub's (@lobehub/icons-static-svg 1.102.0, MIT; Simple Icons carries none). The marks remain
// their owners' trademarks and only name the model a session runs. Any other model gets a chip.

import type { State } from './model';

export type Family = 'claude' | 'gemini' | 'gpt' | 'other';
export type Theme = 'light' | 'dark';

export const FAMILIES: readonly Family[] = ['claude', 'gemini', 'gpt', 'other'];
/**
 * A row's state, or `still`: the working mark with no motion of its own, which the spacesheep view
 * turns itself (`gait`). `working` turns inside the file, for what draws a mark as a plain image.
 */
export type Look = State | 'still';
export const LOOKS: readonly Look[] = ['working', 'still', 'needs_you', 'waiting', 'idle', 'done'];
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
  if (source === 'antigravity') return 'gemini';
  return 'other';
}

/** The model id, or null for none: Claude Code writes `<synthetic>` for turns no model made. */
function realModel(model: string | null): string | null {
  return model && !/^<.*>$/.test(model.trim()) ? model : null;
}

const CLAUDE_TIERS = ['opus', 'sonnet', 'haiku', 'fable'];

/** A reasoning level written into a model's id: Antigravity reports `gemini-4-argon-medium`. */
const EFFORT_SUFFIX = /-(minimal|low|medium|high|xhigh|max)$/i;

/** The effort a Gemini id carries in its name, else null: the row's colour needs no transcript. */
export function effortInModel(model: string | null): string | null {
  const m = realModel(model);
  if (!m || !/gemini/i.test(m)) return null;
  const hit = EFFORT_SUFFIX.exec(m.trim());
  return hit ? hit[1].toLowerCase() : null;
}

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

/**
 * A model id as people say it: `claude-opus-5-5` → `Opus 5.5`, `claude-3-5-sonnet-20241022` →
 * `Sonnet 3.5`, `claude-sonnet-5-5[1m]` → `Sonnet 5.5 1M`, `gemini-2.5-pro` → `Gemini 2.5 Pro`,
 * `gemini-4-argon-medium` → `Gemini 4 Argon` (the level is the effort, shown apart), `gpt-5-codex`
 * → `GPT-5 Codex`. An id it cannot read comes back as given; none, null.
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
    const words = effortInModel(id) ? parts.slice(1, -1) : parts.slice(1);
    return ['Gemini', ...words.map((p) => (/^[\d.]+$/.test(p) ? p : cap(p)))].join(' ') + suffix;
  }
  if (parts[0] === 'gpt' && parts.length > 1) {
    return [`GPT-${parts[1]}`, ...parts.slice(2).map((p) => (p === 'mini' || p === 'nano' ? p : cap(p)))].join(' ') + suffix;
  }
  return model;
}

/** A tier's shape in the row's glyph: a diamond, a circle or a square, by list price. */
export type GlyphShape = 'circle' | 'square' | 'diamond';
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'unknown';

/**
 * A row's glyph (`sheepfold.modelStyle: glyph`): the shape says the tier, the colour says the
 * effort. `media/view.css` draws it. Drawn rather than an emoji since 0.10.0: emoji have a blue and
 * an orange diamond and no other colour, and the three shapes should read as one family.
 */
export interface Glyph {
  shape: GlyphShape;
  level: EffortLevel;
}

/**
 * List price in USD per million output tokens, the one scale all three vendors share: "top model"
 * and "workhorse" are each vendor's words and go stale with the next release, a price does not.
 * A new model is one row here. Standard API rates; a launch discount does not count, so Argon is
 * its $20 from 2026-12-01, not its $10 until then. First match wins. Checked 2026-11-04 (the
 * sources: CHANGELOG 0.10.0).
 */
export const LIST_PRICES: ReadonlyArray<readonly [RegExp, number]> = [
  [/fable|mythos/, 50],
  [/opus/, 20],
  [/sonnet/, 10],
  [/haiku/, 0.5],
  [/astra/, 50],
  [/\bsol\b/, 10],
  [/terra/, 5],
  [/luna/, 0.5],
  [/argon/, 20],
  [/gemini.*\bpro\b/, 12],
  [/gemini.*flash/, 7.5],
];

/** At or above these list prices a model is a diamond, then a circle; below, a square. */
export const DIAMOND_FROM = 40;
export const CIRCLE_FROM = 20;

/** A model's list price (see `LIST_PRICES`), null when the table does not know it. */
export function listPrice(model: string | null): number | null {
  const m = (realModel(model) ?? '').toLowerCase();
  for (const [pattern, price] of LIST_PRICES) if (pattern.test(m)) return price;
  return null;
}

/** The shape a model's list price draws; a model the table does not know is a circle. */
export function glyphShape(model: string | null): GlyphShape {
  const price = listPrice(model);
  if (price === null) return 'circle';
  return price >= DIAMOND_FROM ? 'diamond' : price >= CIRCLE_FROM ? 'circle' : 'square';
}

/** An effort word as the table keys it; anything unreadable is `unknown`. */
export function effortLevel(effort: string | null | undefined): EffortLevel {
  const e = typeof effort === 'string' ? effort.trim().toLowerCase() : '';
  // Codex's `ultra` is its `max` plus delegation; `minimal` is below Claude's lowest word.
  if (e === 'ultra') return 'max';
  if (e === 'minimal') return 'low';
  return e === 'low' || e === 'medium' || e === 'high' || e === 'xhigh' || e === 'max' ? e : 'unknown';
}

/**
 * A session row's glyph: shape = the model's price tier, colour = the session's effort. A yellow
 * circle is Opus or Argon at high effort, a yellow square Sonnet or Sol, a yellow diamond Fable or
 * Astra. No model at all, no glyph (null).
 */
export function effortGlyph(model: string | null, effort: string | null | undefined): Glyph | null {
  if (!realModel(model)) return null;
  return { shape: glyphShape(model), level: effortLevel(effort) };
}

/**
 * A mark's file under media/marks/; `look` is the row's `iconState`. One folder per family, so a
 * file's name is the look and theme alone.
 */
export function markFile(family: Family, look: Look, theme: Theme): string {
  return `${family}/${look}-${theme}.svg`;
}

/** The ways a working mark can move; `media/view.css` draws each as `@keyframes mark-<move>`. */
export type Move = 'turn' | 'unturn' | 'double' | 'stutter';
export const MOVES: readonly Move[] = ['turn', 'unturn', 'double', 'stutter'];

/**
 * How one session's mark moves in the spacesheep view: a move, then a rest upright, for ever.
 * Every session has its own, so a list of working marks never starts or stops as one: they differ
 * in move, in period (which drifts them apart) and in where the cycle started.
 */
export interface Gait {
  move: Move;
  periodMs: number;
  /** Where in the cycle this session sits at the clock's zero. */
  offsetMs: number;
}

// The shortest and longest cycle, and the least of one a move may fill. Together they bound a rest
// under three seconds: at rest a working mark differs from an idle one only by its colour, so a
// glance of a few seconds must always catch it moving. A test reads view.css and holds the bound.
export const GAIT_MIN_MS = 3200;
export const GAIT_MAX_MS = 4800;
export const MOVE_SHARE = 0.4;

/** FNV-1a: the same id gives the same gait in every window and after every reload. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A session's gait: fixed by its id, so a refresh never changes how a mark moves. */
export function gait(sessionId: string): Gait {
  const h = hash(sessionId);
  const steps = (GAIT_MAX_MS - GAIT_MIN_MS) / 100;
  const periodMs = GAIT_MIN_MS + (Math.floor(h / MOVES.length) % (steps + 1)) * 100;
  return { move: MOVES[h % MOVES.length], periodMs, offsetMs: hash(`${sessionId}:phase`) % periodMs };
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
const OPENAI_PATH =
  'M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z';
// A chip: says "a model" without borrowing anyone's mark.
const CHIP_PATH =
  'M9 2v2H7a3 3 0 0 0-3 3v2H2v2h2v2H2v2h2v2a3 3 0 0 0 3 3h2v2h2v-2h2v2h2v-2h2a3 3 0 0 0 3-3v-2h2v-2h-2v-2h2V9h-2V7a3 3 0 0 0-3-3h-2V2h-2v2h-2V2Zm-2 4h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Zm2.5 3.5v5h5v-5Z';

// The needs-you dot: the blue Claude Code's own session list gives a session waiting on you
// (`--app-status-pending`, 2.1.314), so the two sidebars agree. One value reads on both themes.
const NEEDS_YOU = '#3B82F6';
// VS Code's own blue of a link, for the default themes.
const OTHER: Record<Theme, string> = { light: '#007ACC', dark: '#3794FF' };
const CLAUDE_ORANGE = '#D97757';
const GPT_GREEN = '#10A37F';

// How far a resting mark dims: enough to read as asleep beside a working one, little enough that
// its colour still says whose it is on either theme.
const IDLE_OPACITY = '.72';
const DONE_OPACITY = '.42';

/**
 * How far a row's state dims its mark, for whatever sits beside it: the effort glyph wears the same,
 * or a resting GPT mark and a medium glyph are two greens from one hex. Undefined at full strength.
 */
export function restOpacity(look: State): string | undefined {
  return look === 'idle' ? IDLE_OPACITY : look === 'done' ? DONE_OPACITY : undefined;
}

const GLYPHS: Record<Family, string> = { claude: CLAUDE_PATH, gemini: GEMINI_PATH, gpt: OPENAI_PATH, other: CHIP_PATH };

/** The glyph, filled with `paint` (a colour or `url(#g)`). */
function glyph(family: Family, paint: string): string {
  return `<path fill-rule="evenodd" d="${GLYPHS[family]}" fill="${paint}"/>`;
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
export function markSvg(family: Family, look: Look, theme: Theme): string {
  const open = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24">';
  const { paint, defs } = brand(family, theme);
  let body: string;
  switch (look) {
    case 'working':
      // One turn, then a rest upright. SMIL rather than CSS: it runs in an SVG drawn as an image,
      // which is how VS Code draws a tree icon (Regatta's board, through `sessionIcon`), and needs
      // no style block. A file has one rhythm, so only the spacesheep view gives each row its own.
      body = `${defs}<g>${glyph(family, paint)}<animateTransform attributeName="transform" type="rotate" values="0 12 12;360 12 12;360 12 12" keyTimes="0;.4;1" calcMode="spline" keySplines=".45 0 .2 1;0 0 1 1" dur="3.6s" repeatCount="indefinite"/></g>`;
      break;
    case 'still':
      body = `${defs}${glyph(family, paint)}`;
      break;
    case 'needs_you':
      // The mark held still at full size, with the dot over its corner; the mask cuts a gap round
      // the dot so it reads against the mark's own colour. Never shrunk to make room: a test holds it.
      body =
        `${defs}<mask id="d"><rect width="24" height="24" fill="#fff"/><circle cx="19.6" cy="4.4" r="5.9" fill="#000"/></mask>` +
        `<g mask="url(#d)">${glyph(family, paint)}</g><circle cx="19.6" cy="4.4" r="4.4" fill="${NEEDS_YOU}"/>`;
      break;
    case 'waiting':
      // Held still at full strength, as needs you is, with an open ring where its dot would be, in
      // the mark's own colour: back on its own, nothing to do. The same mask cuts the ring its gap.
      body =
        `${defs}<mask id="d"><rect width="24" height="24" fill="#fff"/><circle cx="19.6" cy="4.4" r="5.9" fill="#000"/></mask>` +
        `<g mask="url(#d)">${glyph(family, paint)}</g><circle cx="19.6" cy="4.4" r="3.4" fill="none" stroke="${paint}" stroke-width="1.8"/>`;
      break;
    case 'idle':
      body = `${defs}<g opacity="${IDLE_OPACITY}">${glyph(family, paint)}</g>`;
      break;
    case 'done':
      body = `${defs}<g opacity="${DONE_OPACITY}">${glyph(family, paint)}</g>`;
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
