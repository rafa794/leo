import { glById, isGl } from './glTransition';
import { TRANSITIONS } from './transitions';

/**
 * Transitions for the Android native export (NativeExportPlugin.TransitionEffect): each one is a GL Transitions style
 * `vec4 transition(vec2 uv)` (uv y up) with `getFromColor` / `getToColor` (the outgoing / incoming clip, each its whole
 * canvas on black; `leoSide(uv, 0 | 0.5)` = that side with its alpha), `progress` (eased, like render.ts) and `leoP` (linear 0 → 1), `ratio` = W / H, `leoRes` = W, H in px.
 * The basic ones are the canvas ones of transitions.ts (beginSide / endSide) written as shaders; keep them in step.
 */
const HELP = `
bool inside(vec2 uv) { return uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0; }
vec4 fromAt(vec2 uv) { return inside(uv) ? getFromColor(uv) : vec4(0.0, 0.0, 0.0, 1.0); }
vec4 toRaw(vec2 uv) { return inside(uv) ? leoSide(uv, 0.5) : vec4(0.0); }
vec4 lay(vec4 under, vec4 top, float a) { return vec4(under.rgb * (1.0 - a * top.a) + top.rgb * a, 1.0); }
vec2 zoomed(vec2 uv, float k) { return (uv - 0.5) / k + 0.5; }
vec2 spun(vec2 uv, float a, float k) { vec2 d = (uv - 0.5) * leoRes; d = mat2(cos(a), sin(a), -sin(a), cos(a)) * d / k; return d / leoRes + 0.5; }
`;
// (canvas: the incoming clip is drawn over the outgoing one only where its picture is: leoSide's alpha, when the
// native side keeps it; rgb is already over black)
/** in drawn over out: the moved incoming picture over the moved outgoing one */
const over = (fromUv: string, toUv: string) => `vec4 transition(vec2 uv) { return lay(fromAt(${fromUv}), toRaw(${toUv}), 1.0); }`;
const toColour = (c: string) => `vec4 transition(vec2 uv) {
  if (leoP < 0.5) return mix(getFromColor(uv), vec4(${c}), min(1.0, leoP * 2.0));
  return mix(lay(vec4(${c}), toRaw(uv), 1.0), vec4(${c}), min(1.0, (1.0 - leoP) * 2.0)); }`;
const PI = '3.14159265';

const BASIC: Record<string, string> = {
  fade: 'vec4 transition(vec2 uv) { return lay(getFromColor(uv), toRaw(uv), progress); }',
  black: toColour('0.0, 0.0, 0.0, 1.0'),
  white: toColour('1.0, 1.0, 1.0, 1.0'),
  'slide-left': over('uv', 'uv - vec2(1.0 - progress, 0.0)'),
  'slide-right': over('uv', 'uv + vec2(1.0 - progress, 0.0)'),
  'slide-up': over('uv', 'uv + vec2(0.0, 1.0 - progress)'),
  'slide-down': over('uv', 'uv - vec2(0.0, 1.0 - progress)'),
  'push-left': over('uv + vec2(progress, 0.0)', 'uv - vec2(1.0 - progress, 0.0)'),
  'push-right': over('uv - vec2(progress, 0.0)', 'uv + vec2(1.0 - progress, 0.0)'),
  'push-up': over('uv - vec2(0.0, progress)', 'uv + vec2(0.0, 1.0 - progress)'),
  'wipe-left': 'vec4 transition(vec2 uv) { return uv.x >= 1.0 - progress ? lay(getFromColor(uv), toRaw(uv), 1.0) : getFromColor(uv); }',
  'wipe-right': 'vec4 transition(vec2 uv) { return uv.x <= progress ? lay(getFromColor(uv), toRaw(uv), 1.0) : getFromColor(uv); }',
  circle: `vec4 transition(vec2 uv) {
  return length((uv - 0.5) * leoRes) <= progress * length(leoRes) / 2.0 + 0.5 ? lay(getFromColor(uv), toRaw(uv), 1.0) : getFromColor(uv); }`,
  'zoom-in': 'vec4 transition(vec2 uv) { return lay(fromAt(zoomed(uv, 1.0 + 0.6 * progress)), toRaw(zoomed(uv, 1.4 - 0.4 * progress)), progress); }',
  'zoom-out': 'vec4 transition(vec2 uv) { return lay(fromAt(zoomed(uv, 1.0 - 0.35 * progress)), toRaw(zoomed(uv, 0.65 + 0.35 * progress)), progress); }',
  spin: `vec4 transition(vec2 uv) {
  vec4 c = fromAt(spun(uv, progress * ${PI}, 1.0 - 0.8 * progress));
  return lay(vec4(c.rgb * (1.0 - progress * 0.5), 1.0), toRaw(spun(uv, -(1.0 - progress) * ${PI}, 0.2 + 0.8 * progress)), progress); }`,
};

/** The shader body for a transition, or why it can't be done natively. */
export function nativeTransitionGlsl(id: string): { glsl: string } | string {
  if (isGl(id)) {
    const t = glById(id);
    return t ? { glsl: t.glsl } : `transition ${id}: GL catalog not loaded`;
  }
  if (BASIC[id]) return { glsl: HELP + BASIC[id] };
  return TRANSITIONS.some((t) => t.id === id) ? `transition ${id}: no native shader` : `transition ${id}: unknown`;
}
