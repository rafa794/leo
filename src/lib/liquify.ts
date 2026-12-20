import { newCanvas } from './canvas';
/**
 * "Remodelar" (liquify) for the photo editor: Deformar, Girar hacia la izquierda / derecha, Reducir, Aumentar, Restaurar.
 *
 * The picture is bent by a DISPLACEMENT FIELD: for each output point p the picture is read at p + d(p) (backward
 * mapping, so nothing tears or leaves holes). d is stored on a coarse grid (one node every `cell` picture pixels, ~¼ of
 * the resolution on big photos) and read with bilinear interpolation, so it is smooth, small (12 MP → ~6 MB) and every
 * brush dab only touches the nodes under the brush.
 *
 * A dab composes a small offset e(p) onto the field: out'(p) = out(p + e(p))  ⇒  d'(p) = e(p) + d(p + e(p)).
 * Composing (instead of adding) is what lets you push the same thing several times and keep it in one piece.
 *
 * Drawing: one WebGL2 pass (the field is an RG32F texture read with texelFetch + manual bilinear), with a plain CPU
 * fallback that gives the same picture. All coordinates are picture pixels of the full-size photo; render() can draw
 * any size of it (`scale`), so the preview and the final bake use the same field.
 *
 * Everything that isn't drawing (the field math) is DOM-free and unit-tested.
 */

export type LiquifyTool = 'push' | 'twirlL' | 'twirlR' | 'pinch' | 'bloat' | 'restore';

/** Max rotation of one twirl dab (radians, at strength 1, at the brush centre). */
const TWIRL_STEP = 0.12;
/** Max shrink / grow of one pinch / bloat dab (fraction of the distance to the centre, at strength 1). */
const PINCH_STEP = 0.07;
/** How much of the deformation one restore dab removes (at strength 1, at the brush centre). */
const RESTORE_STEP = 0.35;

const brushFalloff = (t: number) => (t >= 1 ? 0 : (1 - t * t) * (1 - t * t));

export class Liquify {
  readonly w: number;
  readonly h: number;
  readonly cell: number;
  readonly gw: number;
  readonly gh: number;
  /** dx, dy per grid node, row-major (node (i, j) is at picture (i·cell, j·cell)). */
  d: Float32Array;
  private tmp: Float32Array;
  /** Bumped on every change (the GL renderer re-uploads the field only when it moved). */
  version = 0;

  /** w, h: size of the full picture in pixels. cell: grid step in pixels (default: ~1024 nodes on the long side, ≥ 2). */
  constructor(w: number, h: number, cell?: number) {
    this.w = Math.max(1, Math.round(w));
    this.h = Math.max(1, Math.round(h));
    this.cell = cell ?? Math.max(2, Math.ceil(Math.max(this.w, this.h) / 1024));
    this.gw = Math.ceil(this.w / this.cell) + 1;
    this.gh = Math.ceil(this.h / this.cell) + 1;
    this.d = new Float32Array(this.gw * this.gh * 2);
    this.tmp = new Float32Array(this.d.length);
  }

  /** Displacement at picture point (x, y), bilinear (clamped at the borders). */
  sample(x: number, y: number, o: { x: number; y: number } = { x: 0, y: 0 }) {
    sampleGrid(this.d, this.gw, this.gh, this.cell, x, y, o);
    return o;
  }

  /** True while nothing is deformed (e.g. to skip the warp). */
  isIdentity(eps = 0.01) {
    const d = this.d;
    for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > eps) return false;
    return true;
  }

  reset() {
    this.d.fill(0);
    this.version++;
  }

  /** Copy of the field, for undo. */
  snapshot(): Float32Array {
    return this.d.slice();
  }

  /** Goes back to a snapshot() of this same Liquify. */
  restore(snap: Float32Array) {
    if (snap.length !== this.d.length) throw new Error('liquify: snapshot of another size');
    this.d.set(snap);
    this.version++;
  }

  clone(): Liquify {
    const c = new Liquify(this.w, this.h, this.cell);
    c.d.set(this.d);
    return c;
  }

  /**
   * One brush dab / drag segment, in full-picture pixels.
   * - push ("Deformar"): drags the picture from (prevX, prevY) to (x, y); strength 1 = the centre follows the finger.
   * - twirlL / twirlR ("Girar hacia la izquierda / derecha"), pinch ("Reducir"), bloat ("Aumentar"), restore
   *   ("Restaurar"): act around (x, y) every time they are called, so call them repeatedly while the finger is down
   *   (e.g. every animation frame and on every move). Along a drag they are applied every radius / 5.
   * strength: 0…1. radius: picture pixels.
   */
  stroke(tool: LiquifyTool, x: number, y: number, prevX: number, prevY: number, radius: number, strength: number) {
    const R = Math.max(1, radius);
    const s = Math.max(0, Math.min(1, strength));
    if (s === 0) return;
    const dx = x - prevX, dy = y - prevY;
    const len = Math.hypot(dx, dy);
    if (tool === 'push') {
      if (len < 1e-6) return;
      const steps = Math.max(1, Math.ceil(len / (R * 0.2)));
      const vx = (dx / steps) * s, vy = (dy / steps) * s;
      for (let k = 0; k < steps; k++) {
        const cx = prevX + (dx * k) / steps, cy = prevY + (dy * k) / steps;
        this.dab(cx, cy, R, (px, py, w, o) => {
          o.x = -vx * w;
          o.y = -vy * w;
        });
      }
      return;
    }
    const steps = len > R * 0.2 ? Math.ceil(len / (R * 0.2)) : 1;
    for (let k = 1; k <= steps; k++) {
      const cx = steps === 1 ? x : prevX + (dx * k) / steps, cy = steps === 1 ? y : prevY + (dy * k) / steps;
      if (tool === 'restore') {
        this.fade(cx, cy, R, RESTORE_STEP * s);
        continue;
      }
      if (tool === 'twirlL' || tool === 'twirlR') {
        // picture y points down, so a positive angle with the usual rotation matrix turns clockwise on screen
        const phi = (tool === 'twirlR' ? 1 : -1) * TWIRL_STEP * s;
        this.dab(cx, cy, R, (px, py, w, o) => {
          const a = -phi * w, c = Math.cos(a), sn = Math.sin(a);
          const rx = px - cx, ry = py - cy;
          o.x = c * rx - sn * ry - rx;
          o.y = sn * rx + c * ry - ry;
        });
        continue;
      }
      // pinch reads further out (the content shrinks towards the centre), bloat reads closer in (it grows)
      const k0 = (tool === 'pinch' ? 1 : -1) * PINCH_STEP * s;
      this.dab(cx, cy, R, (px, py, w, o) => {
        o.x = (px - cx) * k0 * w;
        o.y = (py - cy) * k0 * w;
      });
    }
  }

  /**
   * Composes an arbitrary backward offset e(p) inside a box (picture pixels): used by the face retouch to build its
   * smooth landmark warps. `fn` writes e into `o` (leave it 0 for "no change").
   */
  compose(x0: number, y0: number, x1: number, y1: number, fn: (px: number, py: number, o: { x: number; y: number }) => void, margin = 0) {
    this.region(x0, y0, x1, y1, margin, (px, py, o) => {
      fn(px, py, o);
      return o.x !== 0 || o.y !== 0;
    });
  }

  /** A dab with brush falloff around (cx, cy). */
  private dab(cx: number, cy: number, R: number, fn: (px: number, py: number, w: number, o: { x: number; y: number }) => void) {
    const R2 = R * R;
    this.region(cx - R, cy - R, cx + R, cy + R, R * 0.6, (px, py, o) => {
      const r2 = (px - cx) * (px - cx) + (py - cy) * (py - cy);
      if (r2 >= R2) return false;
      const t = 1 - r2 / R2;
      fn(px, py, t * t, o);
      return true;
    });
  }

  /** Walks the nodes inside a box, composing e(p) = fn(p) onto the field (reads the old field from a copy). */
  private region(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    margin: number,
    fn: (px: number, py: number, o: { x: number; y: number }) => boolean,
  ) {
    const { cell, gw, gh, d, tmp } = this;
    const i0 = Math.max(0, Math.floor(x0 / cell)), i1 = Math.min(gw - 1, Math.ceil(x1 / cell));
    const j0 = Math.max(0, Math.floor(y0 / cell)), j1 = Math.min(gh - 1, Math.ceil(y1 / cell));
    if (i0 > i1 || j0 > j1) return;
    // rows the offsets can read from: the box plus a margin (offsets stay well under the brush radius)
    const m = Math.ceil(margin / cell) + 2;
    const r0 = Math.max(0, j0 - m), r1 = Math.min(gh - 1, j1 + m);
    tmp.set(d.subarray(r0 * gw * 2, (r1 + 1) * gw * 2), r0 * gw * 2);
    const o = { x: 0, y: 0 }, s = { x: 0, y: 0 };
    let changed = false;
    for (let j = j0; j <= j1; j++) {
      const py = j * cell;
      for (let i = i0; i <= i1; i++) {
        const px = i * cell;
        o.x = o.y = 0;
        if (!fn(px, py, o)) continue;
        const qx = px + o.x, qy = py + o.y;
        // keep reads inside the copied rows
        sampleGrid(tmp, gw, gh, cell, qx, Math.min(Math.max(qy, r0 * cell), r1 * cell), s);
        const k = (j * gw + i) * 2;
        d[k] = o.x + s.x;
        d[k + 1] = o.y + s.y;
        changed = true;
      }
    }
    if (changed) this.version++;
  }

  /** Restore: d ← d · (1 − amount · falloff). */
  private fade(cx: number, cy: number, R: number, amount: number) {
    const { cell, gw, gh, d } = this;
    const i0 = Math.max(0, Math.floor((cx - R) / cell)), i1 = Math.min(gw - 1, Math.ceil((cx + R) / cell));
    const j0 = Math.max(0, Math.floor((cy - R) / cell)), j1 = Math.min(gh - 1, Math.ceil((cy + R) / cell));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const w = brushFalloff(Math.hypot(i * cell - cx, j * cell - cy) / R);
        if (w <= 0) continue;
        const k = (j * gw + i) * 2, f = 1 - amount * w;
        d[k] *= f;
        d[k + 1] *= f;
        if (Math.abs(d[k]) < 0.02) d[k] = 0;
        if (Math.abs(d[k + 1]) < 0.02) d[k + 1] = 0;
      }
    this.version++;
  }

  /**
   * Draws the deformed picture into `out` (a 2D canvas), resized to round(w·scale) × round(h·scale).
   * `src` may be any size (a preview copy or the full photo): it is stretched over the w × h picture.
   */
  render(src: CanvasImageSource, out: HTMLCanvasElement, scale = 1): HTMLCanvasElement {
    const ow = Math.max(1, Math.round(this.w * scale)), oh = Math.max(1, Math.round(this.h * scale));
    if (out.width !== ow) out.width = ow;
    if (out.height !== oh) out.height = oh;
    const ctx = out.getContext('2d')!;
    if (this.isIdentity()) {
      ctx.clearRect(0, 0, ow, oh);
      ctx.drawImage(src, 0, 0, ow, oh);
      return out;
    }
    const gl = warpGL(src, this, ow, oh);
    if (gl) {
      ctx.clearRect(0, 0, ow, oh);
      ctx.drawImage(gl, 0, 0);
      return out;
    }
    // CPU: read the source at its own size, warp into the output
    const [sw, sh] = sourceSize(src);
    const sc = newCanvas(sw, sh);
    const sctx = sc.getContext('2d', { willReadFrequently: true })!;
    sctx.drawImage(src, 0, 0);
    const sd = sctx.getImageData(0, 0, sw, sh);
    const od = ctx.createImageData(ow, oh);
    warpPixels(sd.data, sw, sh, od.data, ow, oh, this);
    ctx.putImageData(od, 0, 0);
    return out;
  }
}

/** Bilinear read of a dx, dy grid (nodes every `cell` px), clamped to the grid. */
function sampleGrid(d: Float32Array, gw: number, gh: number, cell: number, x: number, y: number, o: { x: number; y: number }) {
  let gx = x / cell, gy = y / cell;
  gx = gx < 0 ? 0 : gx > gw - 1 ? gw - 1 : gx;
  gy = gy < 0 ? 0 : gy > gh - 1 ? gh - 1 : gy;
  const i = Math.min(gw - 2, Math.floor(gx)), j = Math.min(gh - 2, Math.floor(gy));
  if (i < 0 || j < 0) {
    // 1-node-wide grid
    const k = (Math.max(0, j) * gw + Math.max(0, i)) * 2;
    o.x = d[k];
    o.y = d[k + 1];
    return;
  }
  const tx = gx - i, ty = gy - j;
  const k00 = (j * gw + i) * 2, k10 = k00 + 2, k01 = k00 + gw * 2, k11 = k01 + 2;
  const a = (1 - tx) * (1 - ty), b = tx * (1 - ty), c = (1 - tx) * ty, e = tx * ty;
  o.x = d[k00] * a + d[k10] * b + d[k01] * c + d[k11] * e;
  o.y = d[k00 + 1] * a + d[k10 + 1] * b + d[k01 + 1] * c + d[k11 + 1] * e;
}

/**
 * CPU warp (same maths as the shader): out pixel centre q → picture point p = q / scale → source at p + d(p),
 * bilinear, clamped to the edges. RGBA 8-bit buffers.
 */
export function warpPixels(
  src: Uint8ClampedArray,
  sw: number,
  sh: number,
  dst: Uint8ClampedArray,
  ow: number,
  oh: number,
  field: Pick<Liquify, 'w' | 'h' | 'd' | 'gw' | 'gh' | 'cell'>,
) {
  const { w, h, d, gw, gh, cell } = field;
  const kx = w / ow, ky = h / oh; // picture px per output px
  const ux = sw / w, uy = sh / h; // source px per picture px
  const o = { x: 0, y: 0 };
  for (let j = 0; j < oh; j++) {
    const py = (j + 0.5) * ky;
    for (let i = 0; i < ow; i++) {
      const px = (i + 0.5) * kx;
      sampleGrid(d, gw, gh, cell, px, py, o);
      let sx = (px + o.x) * ux - 0.5, sy = (py + o.y) * uy - 0.5;
      sx = sx < 0 ? 0 : sx > sw - 1 ? sw - 1 : sx;
      sy = sy < 0 ? 0 : sy > sh - 1 ? sh - 1 : sy;
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      const x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1);
      const tx = sx - x0, ty = sy - y0;
      const a = (1 - tx) * (1 - ty), b = tx * (1 - ty), c = (1 - tx) * ty, e = tx * ty;
      const p00 = (y0 * sw + x0) * 4, p10 = (y0 * sw + x1) * 4, p01 = (y1 * sw + x0) * 4, p11 = (y1 * sw + x1) * 4;
      const q = (j * ow + i) * 4;
      for (let ch = 0; ch < 4; ch++) dst[q + ch] = src[p00 + ch] * a + src[p10 + ch] * b + src[p01 + ch] * c + src[p11 + ch] * e;
    }
  }
}

export function sourceSize(src: CanvasImageSource): [number, number] {
  const s = src as { naturalWidth?: number; naturalHeight?: number; videoWidth?: number; videoHeight?: number; displayWidth?: number; displayHeight?: number; width?: number | SVGAnimatedLength; height?: number | SVGAnimatedLength };
  if (s.naturalWidth) return [s.naturalWidth, s.naturalHeight!];
  if (s.videoWidth) return [s.videoWidth, s.videoHeight!];
  if (s.displayWidth) return [s.displayWidth, s.displayHeight!];
  const w = typeof s.width === 'number' ? s.width : (s.width?.baseVal.value ?? 1);
  const h = typeof s.height === 'number' ? s.height : (s.height?.baseVal.value ?? 1);
  return [w, h];
}

// ───────────────────────────── WebGL2 ─────────────────────────────

const VS = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D src;
uniform highp sampler2D field; // RG32F, one texel per grid node
uniform vec2 img;   // picture size (px)
uniform vec2 outS;  // output size (px)
uniform float cell;
out vec4 o;
vec2 F(ivec2 q) { return texelFetch(field, q, 0).rg; }
void main() {
  vec2 q = vec2(gl_FragCoord.x, outS.y - gl_FragCoord.y);
  vec2 p = q * img / outS;
  ivec2 G = textureSize(field, 0);
  vec2 g = clamp(p / cell, vec2(0.0), vec2(G - 1));
  ivec2 i0 = min(ivec2(floor(g)), max(G - 2, ivec2(0)));
  ivec2 i1 = min(i0 + 1, G - 1);
  vec2 t = g - vec2(i0);
  vec2 d = mix(mix(F(i0), F(ivec2(i1.x, i0.y)), t.x), mix(F(ivec2(i0.x, i1.y)), F(i1), t.x), t.y);
  o = texture(src, (p + d) / img);
}`;

interface WarpGL {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  prog: WebGLProgram;
  src: WebGLTexture;
  field: WebGLTexture;
  loc: Record<string, WebGLUniformLocation | null>;
  /** which field is in the texture */
  owner: Liquify | null;
  version: number;
}
let G: WarpGL | null | undefined;

function setupGL(): WarpGL | null {
  if (G !== undefined) return G;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: true, antialias: false });
    if (!gl) return (G = null);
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
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    const tex = (unit: number, filter: number) => {
      const t = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    const src = tex(0, gl.LINEAR);
    const field = tex(1, gl.NEAREST);
    const loc: WarpGL['loc'] = {};
    for (const n of ['src', 'field', 'img', 'outS', 'cell']) loc[n] = gl.getUniformLocation(prog, n);
    gl.uniform1i(loc.src, 0);
    gl.uniform1i(loc.field, 1);
    canvas.addEventListener('webglcontextlost', () => (G = undefined));
    return (G = { canvas, gl, prog, src, field, loc, owner: null, version: -1 });
  } catch (e) {
    console.warn('liquify: WebGL2 not available', e);
    return (G = null);
  }
}

/** Frees the GPU memory of a full-size warp (Retrato's save): the shared canvas and source texture back to 1 × 1. */
export function releaseWarpGL() {
  const g = G;
  if (!g) return;
  const { gl } = g;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, g.src);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  g.canvas.width = g.canvas.height = 1;
}

/** Warps `src` through the field with WebGL2 into a shared canvas of ow × oh, or null (no WebGL2 / too big). */
function warpGL(src: CanvasImageSource, f: Liquify, ow: number, oh: number): HTMLCanvasElement | null {
  const g = setupGL();
  if (!g) return null;
  const { gl, canvas, loc } = g;
  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  const [sw, sh] = sourceSize(src);
  if (Math.max(sw, sh, ow, oh, f.gw, f.gh) > max) return null;
  if (canvas.width !== ow) canvas.width = ow;
  if (canvas.height !== oh) canvas.height = oh;
  if (gl.drawingBufferWidth !== ow || gl.drawingBufferHeight !== oh) return null;
  gl.useProgram(g.prog);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, g.src);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src as TexImageSource);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, g.field);
  if (g.owner !== f || g.version !== f.version) {
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, f.gw, f.gh, 0, gl.RG, gl.FLOAT, f.d);
    g.owner = f;
    g.version = f.version;
  }
  gl.uniform2f(loc.img, f.w, f.h);
  gl.uniform2f(loc.outS, ow, oh);
  gl.uniform1f(loc.cell, f.cell);
  gl.viewport(0, 0, ow, oh);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  if (gl.isContextLost()) return null; // (no getError: it waits for the GPU, ~5 ms a frame on phones)
  return canvas;
}

/** A closed tool: the whole GPU context goes (set up again on next use). */
export function dropWarpGL() {
  const g = G;
  G = undefined;
  if (g) {
    (g.gl.getExtension('WEBGL_lose_context') as { loseContext(): void } | null)?.loseContext();
    g.canvas.width = g.canvas.height = 0;
  }
}
