// The per-pixel makeup pass (foundation … shimmer) as one WebGL2 fragment shader: a line-by-line port of the loop in
// `makeupFacePixels` (makeup.ts), which stays as the CPU fallback and the reference. The photo-only maps and the
// masks are float textures uploaded only when their arrays change (they are memoised objects); per frame only the
// region's pixels go up, the uniforms change and the face rect is read back with one readPixels (no getError).

type MakeupGLInput = {
  d: Uint8ClampedArray;
  w: number;
  h: number;
  /** the maps have one value every mk pixels, mw × mh of them (mk = 1: one per pixel) */
  mk: number;
  mw: number;
  mh: number;
  /** mk > 1: the darkest lightness round each pixel (as minL, which is null then), only for this box of the region */
  lash: { a: Float32Array; x0: number; y0: number; w: number; h: number } | null;
  imgX: number;
  imgY: number;
  rect: [number, number, number, number]; // x0, y0, x1, y1 in region pixels
  lr: Float32Array;
  lg: Float32Array;
  lb: Float32Array;
  skinMap: Float32Array | null;
  minL: Float32Array | null;
  g: (Float32Array | null)[]; // skin, under, contour, high, shadow, lips, lipLine, lens, lashBand
  amt: number[]; // fd, cc, ct, hl, sh, lp, ll, ln, sm, la
  skinL: number;
  finish: 0 | 1 | 2; // satin, matte, gloss
  cell: number;
  hash: (x: number, y: number) => number;
  col: Record<'F' | 'skinMean' | 'ctR' | 'HL' | 'L' | 'SH' | 'LP' | 'LL' | 'LN' | 'LA' | 'SM', ArrayLike<number>>;
};

const VS = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uPix, uLow, uM1, uM2, uM3, uHash, uLash;
uniform int uK;
uniform ivec4 uLashBox;
uniform ivec2 uOff, uCell0, uHashN;
uniform vec2 uImg;
uniform float uCell;
uniform vec4 uA, uB, uC; // fd cc ct hl | sh lp ll ln | sm la skinL hasSkinMap
uniform int uFinish;
uniform vec3 uF, uSkinMean, uCtR, uHL, uL, uSH, uLP, uLL, uLN, uLA, uSM;
out vec4 o;
float lum(vec3 c) { return 0.3 * c.r + 0.59 * c.g + 0.11 * c.b; }
float ss(float a, float b, float x) { float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
vec3 setLum(vec3 c, float l) {
  vec3 r = c + (l - lum(c));
  float L = lum(r), n = min(r.r, min(r.g, r.b)), x = max(r.r, max(r.g, r.b));
  if (n < 0.0) r = L + (r - L) * (L / max(1e-6, L - n));
  if (x > 1.0) r = L + (r - L) * ((1.0 - L) / max(1e-6, x - L));
  return r;
}
vec3 pigment(vec3 col, float shade, vec3 C, float amt, float relief) {
  if (amt <= 0.0) return col;
  float s = clamp(shade, 0.35, 1.9);
  float tl = clamp(lum(C) * (1.0 + (s - 1.0) * relief), 0.0, 1.0);
  vec3 t = setLum(C, tl);
  float fade = 0.35 * (1.0 - ss(0.5, 0.9, s)) + 0.4 * ss(1.2, 1.7, s);
  t += (vec3(tl) - t) * fade;
  return col + (t - col) * amt;
}
vec3 lipstick(vec3 col, float shade, vec3 C, float amt) {
  if (amt <= 0.0) return col;
  vec3 orig = col;
  float dark = 1.0 - ss(0.04, 0.2, lum(C));
  float s = clamp(1.0 + (shade - 1.0) * (1.0 - 0.7 * dark), 0.35, 1.9);
  col = pigment(col, s, C, amt * (0.94 + 0.05 * dark), uFinish == 1 ? 0.55 : uFinish == 2 ? 0.95 : 0.8);
  if (uFinish == 0) col += (orig - col) * (0.4 * ss(1.12, 1.6, s) * amt);
  else if (uFinish == 2) col += (1.0 - col) * (0.75 * ss(1.04, 1.4, s) * amt);
  else { float l = lum(col), k = 0.5 * ss(1.1, 1.5, s) * amt; col += (l * 0.97 - col) * k * 0.3; }
  return col;
}
vec3 foundation(vec3 col, vec3 low, float amt) {
  if (amt <= 0.0) return col;
  float skinL = uC.z;
  float k = 1.0 + (lum(uF) / max(0.05, skinL) - 1.0) * 0.75;
  float tl = clamp((skinL + (lum(low) - skinL) * 0.4) * k, 0.0, 1.0);
  vec3 t = setLum(uF, tl);
  float ratio = min(1.2, tl / max(0.05, lum(low)));
  vec3 det = clamp((col - low) * 0.8 * ratio, -0.07, 0.05);
  return col + (t + det - col) * amt * 0.9;
}
// a map at pixel q: as it is, or smoothly between its values when it has one every uK pixels
vec4 map(sampler2D s, ivec2 q) {
  if (uK == 1) return texelFetch(s, q, 0);
  vec2 p = (vec2(q) + 0.5) / float(uK) - 0.5;
  ivec2 i = ivec2(floor(p)), m = textureSize(s, 0) - 1;
  vec2 t = p - vec2(i);
  ivec2 a = clamp(i, ivec2(0), m), b = clamp(i + 1, ivec2(0), m);
  return mix(mix(texelFetch(s, a, 0), texelFetch(s, ivec2(b.x, a.y), 0), t.x), mix(texelFetch(s, ivec2(a.x, b.y), 0), texelFetch(s, b, 0), t.x), t.y);
}
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy) + uOff;
  vec4 px = texelFetch(uPix, q, 0), lo = map(uLow, q);
  vec4 m1 = map(uM1, q), m2 = map(uM2, q);
  vec2 m3 = map(uM3, q).xy;
  if (uK > 1) {
    ivec2 l = q - uLashBox.xy;
    if (any(lessThan(l, ivec2(0))) || any(greaterThanEqual(l, uLashBox.zw))) m3 = vec2(0.0);
    else m3.y = texelFetch(uLash, l, 0).r;
  }
  float mSkin = m1.x, mUnder = m1.y, mCt = m1.z, mHl = m1.w, mSh = m2.x, mLp = m2.y, mLl = m2.z, mLn = m2.w, mLa = m3.x;
  if (mSkin + mUnder + mCt + mHl + mSh + mLp + mLl + mLn + mLa < 0.003) { o = px; return; }
  vec3 col = px.rgb, low = lo.rgb;
  float shade = lum(col) / max(0.03, lum(low));
  if (mSkin > 0.0 && uC.w > 0.5) mSkin *= min(1.0, lo.w * 1.15);
  if (mSkin > 0.0) col = foundation(col, low, uA.x * mSkin);
  if (mUnder > 0.0) {
    float a = uA.y * mUnder;
    float target = max(lum(low), uC.z * 1.04);
    vec3 t = setLum(uSkinMean, clamp(target * clamp(shade, 0.8, 1.25), 0.0, 1.0));
    col += (t - col) * a * 0.7;
  }
  if (mCt > 0.0) { float a = min(1.25, uA.z * (0.55 + 0.7 * uA.z)) * mCt; col *= 1.0 + (uCtR - 1.0) * a; }
  if (mHl > 0.0 && uA.w > 0.0) {
    float a = uA.w * mHl * 0.38 * ss(0.6, 1.1, shade);
    col += (uHL * uL - col) * a * max(vec3(0.0), 1.0 - col * 0.6);
  }
  if (mSh > 0.0 && uB.x > 0.0) col = pigment(col, shade, uSH, uB.x * mSh * 0.82, 0.65);
  if (mLp > 0.0 && uB.y > 0.0) col = lipstick(col, shade, uLP, uB.y * mLp);
  if (mLl > 0.0) col = pigment(col, shade, uLL, uB.z * mLl * 0.85, 0.6);
  if (mLa > 0.0) {
    float ll = max(0.05, lum(low)), mn = m3.y;
    float dark = ss(0.08, 0.3, (ll - mn) / ll);
    if (dark > 0.0) {
      vec3 t = setLum(uLA, min(lum(col), mn * 0.55 + lum(uLA) * 0.3));
      col += (t - col) * (uC.y * mLa * dark * 0.85);
    }
  }
  if (mLn > 0.0) {
    float a = uB.w * mLn * (1.0 - ss(0.65, 0.85, lum(col)));
    vec3 t = setLum(uLN, clamp(lum(col) * 1.25 + 0.04, 0.0, 1.0));
    col += (t - col) * a * 0.85;
  }
  if (uC.x > 0.0) {
    float m = max(mSh, max(mHl * 0.8, uFinish == 2 ? mLp * 0.5 : 0.0));
    if (m > 0.0) {
      vec2 X = (uImg + vec2(q) + 0.5) / uCell;
      vec2 c = floor(X);
      vec3 hh = texelFetch(uHash, clamp(ivec2(c) - uCell0, ivec2(0), uHashN - 1), 0).xyz;
      if (hh.x < 0.16) {
        vec2 off = (hh.yz - 0.5) * 0.5 + 0.5;
        float k = max(0.0, 1.0 - length(X - c - off) * 1.8) * uC.x * m * (0.9 + hh.x * 2.0);
        col += (uSM - col) * min(1.0, k);
      }
      col += (uSM - col) * 0.16 * uC.x * m * (0.5 + 0.5 * ss(0.6, 1.2, shade));
    }
  }
  o = vec4(clamp(col, 0.0, 1.0), px.a);
}`;

type G = {
  gl: WebGL2RenderingContext;
  prog: WebGLProgram;
  tex: WebGLTexture[]; // pix, low, m1, m2, m3, hash, out, lash
  fbo: WebGLFramebuffer;
  u: (n: string) => WebGLUniformLocation | null;
  keys: unknown[][]; // identities of what each texture holds
  outSize: [number, number];
};
let GS: G | null | undefined;

function setup(): G | null {
  if (GS !== undefined) return GS;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const gl = canvas.getContext('webgl2', { antialias: false, depth: false, alpha: true, premultipliedAlpha: false });
    if (!gl) return (GS = null);
    const sh = (type: number, code: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, code);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.bindAttribLocation(prog, 0, 'p');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const tex = Array.from({ length: 8 }, () => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      for (const [k, v] of [
        [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
        [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      ])
        gl.texParameteri(gl.TEXTURE_2D, k, v);
      return t;
    });
    const locs = new Map<string, WebGLUniformLocation | null>();
    const u = (n: string) => {
      if (!locs.has(n)) locs.set(n, gl.getUniformLocation(prog, n));
      return locs.get(n)!;
    };
    ['uPix', 'uLow', 'uM1', 'uM2', 'uM3', 'uHash'].forEach((n, i) => gl.uniform1i(u(n), i));
    gl.uniform1i(u('uLash'), 7);
    canvas.addEventListener('webglcontextlost', () => (GS = undefined));
    return (GS = { gl, prog, tex, fbo: gl.createFramebuffer()!, u, keys: [[], [], [], [], [], [], [], []], outSize: [0, 0] });
  } catch (e) {
    console.warn('makeup: WebGL2 pass not available', e);
    return (GS = null);
  }
}

/** True when regions this big can go through the GPU pass. */
export const makeupGLReady = (side: number) => {
  const g = setup();
  return !!g && side <= (g.gl.getParameter(g.gl.MAX_TEXTURE_SIZE) as number);
};

/** Compiles the shader ahead (it cost ~0.4 s on the first slider move on phones). */
export const warmMakeupGL = () => void setup();

/**
 * Frees the GPU memory of a full-size pass (Retrato's save): every texture back to 1 × 1. A 12 MP face region left
 * ~250 MB of float textures behind, and the WebView was killed for memory (Galaxy S22, Dec 2026).
 */
export function releaseMakeupGL() {
  const g = GS;
  if (!g) return;
  const { gl } = g;
  for (let i = 0; i < g.tex.length; i++) {
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, g.tex[i]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    g.keys[i] = [];
  }
  gl.bindTexture(gl.TEXTURE_2D, null);
  g.outSize = [1, 1];
}

const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, i) => v === b[i]);

function interleave(w: number, h: number, maps: (Float32Array | null)[], comps: 2 | 4) {
  const n = w * h, a = new Float32Array(n * comps);
  maps.forEach((m, c) => {
    if (m) for (let i = 0; i < n; i++) a[i * comps + c] = m[i];
  });
  return a;
}
/** interleaved maps made ahead, in steps (`prepMakeupPass`) */
let prepped: { key: unknown[]; a: Float32Array }[] = [];
/** the maps each float texture of a pass is made from (units 1–4) */
const passMaps = (inp: MakeupGLInput): [number, (Float32Array | null)[], 2 | 4][] => [
  [1, [inp.lr, inp.lg, inp.lb, inp.skinMap], 4],
  [2, inp.g.slice(0, 4), 4],
  [3, inp.g.slice(4, 8), 4],
  [4, [inp.minL || inp.lash ? inp.g[8] : null, inp.minL], 2],
];
/**
 * A pass's float maps interleaved ahead, one texture per step, with no GL call (so another pass may run in between):
 * the first makeup pass of a photo spent ~40 ms of one task on it (S22).
 */
export function* prepMakeupPass(inp: MakeupGLInput): Generator<void, void> {
  for (const [unit, maps, comps] of passMaps(inp)) {
    const key = [inp.mw, inp.mh, ...maps];
    if ((GS && same(GS.keys[unit], key)) || prepped.some((p) => same(p.key, key))) continue;
    prepped.push({ key, a: interleave(inp.mw, inp.mh, maps, comps) });
    if (prepped.length > 8) prepped.shift();
    yield;
  }
}

/** Interleaves up to 4 float maps (missing = 0) into one RGBA32F texture, only when one of them changed. */
function upFloat(g: G, unit: number, w: number, h: number, maps: (Float32Array | null)[], comps: 2 | 4) {
  const key = [w, h, ...maps];
  if (same(g.keys[unit], key)) return;
  const { gl } = g;
  const hit = prepped.find((p) => same(p.key, key));
  if (hit) prepped = prepped.filter((p) => p !== hit);
  const a = hit?.a ?? interleave(w, h, maps, comps);
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, g.tex[unit]);
  gl.texImage2D(gl.TEXTURE_2D, 0, comps === 4 ? gl.RGBA32F : gl.RG32F, w, h, 0, comps === 4 ? gl.RGBA : gl.RG, gl.FLOAT, a);
  g.keys[unit] = key;
}

/** A pass on its way: `take()` = its pixels (of `rect`), null while the GPU works, 'lost' if they won't come. */
export interface MakeupJob { take(): { px: Uint8Array; rect: number[] } | null | 'lost'; /** given up: its buffer and fence go */ drop(): void }
/** The pass without waiting for it. null = not possible. */
export function makeupPixelsJob(inp: MakeupGLInput): MakeupJob | null {
  if (!drawPass(inp) || !GS) return null;
  const { gl } = GS, rect = [...inp.rect], rw = rect[2] - rect[0], rh = rect[3] - rect[1];
  if (rw <= 0 || rh <= 0) return null;
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
  gl.bufferData(gl.PIXEL_PACK_BUFFER, rw * rh * 4, gl.STREAM_READ);
  gl.readPixels(0, 0, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, 0);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  if (!sync) return null;
  return {
    take() {
      if (gl.isContextLost()) return 'lost';
      if (gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED) return null;
      const px = new Uint8Array(rw * rh * 4);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteSync(sync);
      gl.deleteBuffer(buf);
      return { px, rect };
    },
    drop() {
      if (gl.isContextLost()) return;
      gl.deleteSync(sync);
      gl.deleteBuffer(buf);
    },
  };
}

/** Runs the pass on the GPU, in place on `inp.d`. False = not possible here (the caller runs the CPU loop). */
export function makeupPixelsGL(inp: MakeupGLInput): boolean {
  if (!drawPass(inp)) return false;
  const { gl } = GS!, { w, d } = inp, [x0, y0, x1, y1] = inp.rect, rw = x1 - x0, rh = y1 - y0;
  if (rw <= 0 || rh <= 0) return true;
  const px = new Uint8Array(rw * rh * 4);
  gl.readPixels(0, 0, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, px);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  for (let j = 0; j < rh; j++) d.set(px.subarray(j * rw * 4, (j + 1) * rw * 4), ((y0 + j) * w + x0) * 4);
  return true;
}

/** Draws the pass into its own texture, left bound to be read. */
function drawPass(inp: MakeupGLInput): boolean {
  const g = setup();
  if (!g) return false;
  const { gl } = g;
  const { w, h, d } = inp;
  const [x0, y0, x1, y1] = inp.rect;
  const rw = x1 - x0, rh = y1 - y0;
  if (rw <= 0 || rh <= 0) return true;
  if (Math.max(w, h) > (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number)) return false;
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  // the region's pixels (change every frame: the skin pass under them may have moved)
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, g.tex[0]);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, d);
  const { mk, mw, mh, lash } = inp;
  for (const [unit, maps, comps] of passMaps(inp)) upFloat(g, unit, mw, mh, maps, comps);
  if (mk > 1) {
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, g.tex[7]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, lash?.w ?? 1, lash?.h ?? 1, 0, gl.RED, gl.FLOAT, lash?.a ?? new Float32Array(1));
  }
  // the shimmer's random numbers per grid cell, computed with the CPU's own hash (GPU sin() is not precise enough)
  const cell = inp.cell;
  const cx0 = Math.floor((inp.imgX + 0.5) / cell) - 1, cy0 = Math.floor((inp.imgY + 0.5) / cell) - 1;
  const hw = Math.floor((inp.imgX + w) / cell) + 2 - cx0, hh = Math.floor((inp.imgY + h) / cell) + 2 - cy0;
  const hk = [cell, cx0, cy0, hw, hh];
  if (!same(g.keys[5], hk)) {
    const a = new Float32Array(hw * hh * 4);
    for (let j = 0; j < hh; j++)
      for (let i = 0; i < hw; i++) {
        const cx = cx0 + i, cy = cy0 + j, o = (j * hw + i) * 4;
        a[o] = inp.hash(cx, cy);
        a[o + 1] = inp.hash(cx + 7, cy);
        a[o + 2] = inp.hash(cx, cy + 7);
      }
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, g.tex[5]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, hw, hh, 0, gl.RGBA, gl.FLOAT, a);
    g.keys[5] = hk;
  }
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  for (const i of [0, 1, 2, 3, 4, 5, 7]) {
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, g.tex[i]);
  }
  // render target: an RGBA8 texture the size of the face rect (straight alpha, rows top-down = image rows)
  gl.activeTexture(gl.TEXTURE6);
  gl.bindTexture(gl.TEXTURE_2D, g.tex[6]);
  if (g.outSize[0] !== rw || g.outSize[1] !== rh) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, rw, rh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    g.outSize = [rw, rh];
  }
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, g.fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, g.tex[6], 0);
  gl.useProgram(g.prog);
  const { u } = g, A = inp.amt, C = inp.col;
  gl.uniform2i(u('uOff'), x0, y0);
  gl.uniform1i(u('uK'), mk);
  gl.uniform4i(u('uLashBox'), lash?.x0 ?? 0, lash?.y0 ?? 0, lash?.w ?? 0, lash?.h ?? 0);
  gl.uniform2i(u('uCell0'), cx0, cy0);
  gl.uniform2i(u('uHashN'), hw, hh);
  gl.uniform2f(u('uImg'), inp.imgX, inp.imgY);
  gl.uniform1f(u('uCell'), cell);
  gl.uniform4f(u('uA'), A[0], A[1], A[2], A[3]);
  gl.uniform4f(u('uB'), A[4], A[5], A[6], A[7]);
  gl.uniform4f(u('uC'), A[8], A[9], inp.skinL, inp.skinMap && inp.g[0] ? 1 : 0);
  gl.uniform1i(u('uFinish'), inp.finish);
  for (const k of ['F', 'skinMean', 'ctR', 'HL', 'L', 'SH', 'LP', 'LL', 'LN', 'LA', 'SM'] as const) gl.uniform3f(u('u' + k[0].toUpperCase() + k.slice(1)), C[k][0], C[k][1], C[k][2]);
  gl.viewport(0, 0, rw, rh);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  if ((window as { __orionCapture?: boolean }).__orionCapture) capture(inp);
  return !gl.isContextLost();
}

/** Test only (native-vs-web makeup benchmark, makeupBench.ts): the last pass's inputs, as the textures hold them. */
export const MAKEUP_FS = FS;
export type PassTextures = { t: Float32Array[]; hash: Float32Array; hw: number; hh: number; lash: { a: Float32Array; w: number; h: number } | null };
export let captured: null | (PassTextures & {
  w: number; h: number; mk: number; mw: number; mh: number; rect: number[]; pix: Uint8Array;
  i: Record<string, number[]>; f: Record<string, number[]>; inp: MakeupGLInput;
}) = null;
/** the shimmer's hash grid of a pass (as drawPass) */
function hashBox(inp: MakeupGLInput) {
  const cell = inp.cell;
  const cx0 = Math.floor((inp.imgX + 0.5) / cell) - 1, cy0 = Math.floor((inp.imgY + 0.5) / cell) - 1;
  return { cx0, cy0, hw: Math.floor((inp.imgX + inp.w) / cell) + 2 - cx0, hh: Math.floor((inp.imgY + inp.h) / cell) + 2 - cy0 };
}
/** A pass's shimmer hash grid and lash map (units 5 and 7), without the interleaved maps (native builds those itself). */
export function passExtras(inp: MakeupGLInput) {
  const { mk, lash } = inp, { cx0, cy0, hw, hh } = hashBox(inp);
  const hash = new Float32Array(hw * hh * 4);
  for (let j = 0; j < hh; j++)
    for (let i = 0; i < hw; i++) {
      const cx = cx0 + i, cy = cy0 + j, o = (j * hw + i) * 4;
      (hash[o] = inp.hash(cx, cy)), (hash[o + 1] = inp.hash(cx + 7, cy)), (hash[o + 2] = inp.hash(cx, cy + 7));
    }
  return { hash, hw, hh, lash: mk > 1 ? (lash ? { a: lash.a, w: lash.w, h: lash.h } : { a: new Float32Array(1), w: 1, h: 1 }) : null };
}
/** What a pass's textures hold (units 1–5 and 7, as drawPass uploads them): for the native picture (nativeRetouch.ts). */
export function passTextures(inp: MakeupGLInput): PassTextures {
  const { mw, mh, mk, lash } = inp, n = mw * mh, { cx0, cy0, hw, hh } = hashBox(inp);
  const il = (maps: (Float32Array | null)[], comps: number) => {
    const a = new Float32Array(n * comps);
    maps.forEach((m, c) => {
      if (m) for (let k = 0; k < n; k++) a[k * comps + c] = m[k];
    });
    return a;
  };
  const hash = new Float32Array(hw * hh * 4);
  for (let j = 0; j < hh; j++)
    for (let i = 0; i < hw; i++) {
      const cx = cx0 + i, cy = cy0 + j, o = (j * hw + i) * 4;
      (hash[o] = inp.hash(cx, cy)), (hash[o + 1] = inp.hash(cx + 7, cy)), (hash[o + 2] = inp.hash(cx, cy + 7));
    }
  return {
    hash, hw, hh, lash: mk > 1 ? (lash ? { a: lash.a, w: lash.w, h: lash.h } : { a: new Float32Array(1), w: 1, h: 1 }) : null,
    t: [il([inp.lr, inp.lg, inp.lb, inp.skinMap], 4), il(inp.g.slice(0, 4), 4), il(inp.g.slice(4, 8), 4), il([inp.minL || lash ? inp.g[8] : null, inp.minL], 2)],
  };
}
/** A pass's uniforms (ints, floats) as drawPass sets them. */
export function passUniforms(inp: MakeupGLInput) {
  const { mk, lash } = inp, { cx0, cy0, hw, hh } = hashBox(inp), A = inp.amt, C = inp.col, [x0, y0] = inp.rect;
  const f: Record<string, number[]> = {
    uImg: [inp.imgX, inp.imgY], uCell: [inp.cell], uA: A.slice(0, 4), uB: A.slice(4, 8), uC: [A[8], A[9], inp.skinL, inp.skinMap && inp.g[0] ? 1 : 0],
  };
  for (const k of ['F', 'skinMean', 'ctR', 'HL', 'L', 'SH', 'LP', 'LL', 'LN', 'LA', 'SM'] as const) f['u' + k[0].toUpperCase() + k.slice(1)] = Array.from(C[k]);
  const i: Record<string, number[]> = { uOff: [x0, y0], uK: [mk], uLashBox: [lash?.x0 ?? 0, lash?.y0 ?? 0, lash?.w ?? 0, lash?.h ?? 0], uCell0: [cx0, cy0], uHashN: [hw, hh], uFinish: [inp.finish] };
  return { i, f };
}
function capture(inp: MakeupGLInput) {
  captured = { ...passTextures(inp), ...passUniforms(inp), w: inp.w, h: inp.h, mk: inp.mk, mw: inp.mw, mh: inp.mh, rect: [...inp.rect], pix: new Uint8Array(inp.d), inp: { ...inp, d: new Uint8ClampedArray(inp.d) } };
}

/** A closed tool: the whole GPU context goes (set up again on next use). */
export function dropMakeupGL() {
  const g = GS;
  GS = undefined;
  if (g) (g.gl.getExtension('WEBGL_lose_context') as { loseContext(): void } | null)?.loseContext();
}
