/**
 * The big set of transitions (~330, ids "gl:<Name>"): GL Transitions (https://gl-transitions.com, MIT / BSD), small
 * WebGL programs that mix the outgoing picture with the incoming one. The catalog (src/lib/glTransitions.json, made by
 * scripts/transitions.mjs) is a separate chunk loaded when needed; each program is compiled the first time it's used.
 * One pass, two texture reads per pixel for most of them: fine on integrated graphics and phones. Without WebGL (or a
 * program that doesn't compile) the transition falls back to a cross-fade.
 */

export interface GlTr {
  id: string;
  /** name in Spanish / English (fr / pt use English: they're mostly technical names) */
  n: { es: string; en: string };
  /** category */
  c: string;
  /** author, licence */
  a: string;
  l: string;
  glsl: string;
}

export const isGl = (id: string) => id.startsWith('gl:');

let list: GlTr[] | null = null;
let byId = new Map<string, GlTr>();
let loading: Promise<GlTr[]> | null = null;
const listeners = new Set<() => void>();

/** The catalog (loads it the first time). */
export function loadGlTransitions(): Promise<GlTr[]> {
  loading ??= import('./glTransitions.json').then((m) => {
    list = m.default as GlTr[];
    byId = new Map(list.map((t) => [t.id, t]));
    for (const f of listeners) f();
    return list;
  });
  return loading;
}
export const glTransitionsNow = () => list;
export const onGlTransitions = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
export const glName = (t: GlTr, lang: string) => (lang === 'es' ? t.n.es : t.n.en);
export const glById = (id: string) => byId.get(id);

/* ---------- the WebGL engine ---------- */

const VERT = `attribute vec2 p; varying vec2 _uv; void main(){ _uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;
const frag = (glsl: string) => `precision highp float;
varying vec2 _uv;
uniform sampler2D from;
uniform sampler2D to;
uniform float progress;
uniform float ratio;
vec4 getFromColor(vec2 uv) { return texture2D(from, uv); }
vec4 getToColor(vec2 uv) { return texture2D(to, uv); }
${glsl}
void main() { gl_FragColor = transition(_uv); }`;

interface Prog {
  prog: WebGLProgram;
  progress: WebGLUniformLocation | null;
  ratio: WebGLUniformLocation | null;
}

let canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
let gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
let broken = false;
const programs = new Map<string, Prog | null>(); // null = didn't compile
const MAX_PROGRAMS = 24;
let texFrom: WebGLTexture | null = null;
let texTo: WebGLTexture | null = null;

function context() {
  if (gl || broken) return gl;
  try {
    canvas = typeof document !== 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(2, 2);
    gl = (canvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false }) ??
      canvas.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false })) as WebGLRenderingContext | null;
  } catch {
    gl = null;
  }
  if (!gl) {
    broken = true;
    return null;
  }
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const tex = () => {
    const t = gl!.createTexture();
    gl!.bindTexture(gl!.TEXTURE_2D, t);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
    return t;
  };
  texFrom = tex();
  texTo = tex();
  (canvas as HTMLCanvasElement).addEventListener?.('webglcontextlost', () => {
    gl = null;
    programs.clear();
    lastFrom = lastTo = null;
  });
  return gl;
}

/** Whether `id`'s program was already tried (compiled or failed): drawing it costs no compile. */
export const glCompiled = (id: string) => programs.has(id);

function program(id: string): Prog | null {
  if (programs.has(id)) {
    const p = programs.get(id)!;
    programs.delete(id); // most recently used last
    programs.set(id, p);
    return p;
  }
  const t = byId.get(id);
  const g = gl;
  if (!t || !g) return null;
  const sh = (type: number, src: string) => {
    const s = g.createShader(type)!;
    g.shaderSource(s, src);
    g.compileShader(s);
    return s;
  };
  const vs = sh(g.VERTEX_SHADER, VERT);
  const fs = sh(g.FRAGMENT_SHADER, frag(t.glsl));
  const prog = g.createProgram()!;
  g.attachShader(prog, vs);
  g.attachShader(prog, fs);
  g.bindAttribLocation(prog, 0, 'p');
  g.linkProgram(prog);
  g.deleteShader(vs);
  g.deleteShader(fs);
  let p: Prog | null = null;
  if (g.getProgramParameter(prog, g.LINK_STATUS)) {
    g.useProgram(prog);
    g.uniform1i(g.getUniformLocation(prog, 'from'), 0);
    g.uniform1i(g.getUniformLocation(prog, 'to'), 1);
    p = { prog, progress: g.getUniformLocation(prog, 'progress'), ratio: g.getUniformLocation(prog, 'ratio') };
  } else g.deleteProgram(prog);
  programs.set(id, p);
  while (programs.size > MAX_PROGRAMS) {
    const [old, op] = programs.entries().next().value as [string, Prog | null];
    if (op) g.deleteProgram(op.prog);
    programs.delete(old);
  }
  return p;
}

/** Can this transition be drawn now (catalog loaded, WebGL there, program compiles)? */
export function glReady(id: string) {
  if (!list) {
    void loadGlTransitions();
    return false;
  }
  return !!context() && !!program(id);
}

/**
 * Mixes two pictures of the same size with transition `id` at `p` (0 → 1). Returns the canvas holding the result
 * (valid until the next call), or null when it can't (then the caller cross-fades).
 */
let lastFrom: TexImageSource | null = null;
let lastTo: TexImageSource | null = null;
export function glMix(from: TexImageSource, to: TexImageSource, W: number, H: number, id: string, p: number, still = false, at?: { x: number; y: number; cw: number; ch: number }): HTMLCanvasElement | OffscreenCanvas | null {
  if (!glReady(id)) return null;
  // still = the pictures never change (panel tiles): upload them once, not every frame (uploads were most of the cost)
  const reuse = still && from === lastFrom && to === lastTo;
  lastFrom = still ? from : null;
  lastTo = still ? to : null;
  const g = gl!;
  const pr = program(id)!;
  // at = draw into one cell of a bigger canvas (panel tiles: one GPU→canvas copy per frame for all, not one per tile)
  const cw = at?.cw ?? W;
  const ch = at?.ch ?? H;
  if (canvas!.width !== cw || canvas!.height !== ch) {
    canvas!.width = cw;
    canvas!.height = ch;
  }
  g.viewport(at?.x ?? 0, at ? ch - at.y - H : 0, W, H);
  g.useProgram(pr.prog);
  g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, true);
  g.activeTexture(g.TEXTURE0);
  g.bindTexture(g.TEXTURE_2D, texFrom);
  if (!reuse) g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, from);
  g.activeTexture(g.TEXTURE1);
  g.bindTexture(g.TEXTURE_2D, texTo);
  if (!reuse) g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, to);
  g.uniform1f(pr.progress, p);
  g.uniform1f(pr.ratio, W / H);
  g.enableVertexAttribArray(0);
  g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);
  if (!at) {
    g.clearColor(0, 0, 0, 1);
    g.clear(g.COLOR_BUFFER_BIT);
  }
  g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
  return canvas;
}

/** Ids whose program doesn't compile here (for the tests / the catalog script). */
export async function brokenGlTransitions(): Promise<string[]> {
  const all = await loadGlTransitions();
  if (!context()) return all.map((t) => t.id);
  return all.filter((t) => !program(t.id)).map((t) => t.id);
}

/** The export waits for the catalog when the project uses one of these (the preview redraws when it arrives). */
export async function glAssetsReady(clips: readonly object[]) {
  if (clips.some((c) => isGl((c as { transition?: { id: string } }).transition?.id ?? ''))) await loadGlTransitions();
}
