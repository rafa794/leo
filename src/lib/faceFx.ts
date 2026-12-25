import type { ClipAiFx } from '../types';
import { newCanvas } from './canvas';
import { faceInfo, lerpFaces, MAX_WARPS, warpItems, WARP_IDS, type FaceInfo, type P, type WarpItem } from './faceFxGeom';

/**
 * «Efectos IA › Cara / Adornos de cara»: effects that follow the FACES (InShot-like face effects), all our own, drawn by
 * code. The faces come from the same face landmarker as Retrato / Maquillaje (`detectLandmarks`: MediaPipe on the
 * phone's GPU on Android, the web model elsewhere), found on a ≤ 480 px copy of the frame:
 * - photos: once per picture;
 * - videos: live while playing (one detection at a time, the nearest result in between, linear between two samples),
 *   and exactly on each frame when exporting (`facesReady`, awaited by the exporter): preview and export match.
 * Warps (big head / eyes / mouth, stretch, waves) run in a tiny WebGL2 shader; the rest is canvas 2D on top.
 */

// ---------- faces over time ----------
type Norm = Float32Array;
const stills = new WeakMap<object, Norm[]>();
const stillBusy = new WeakSet<object>();
const clips = new Map<string, { t: number; f: Norm[] }[]>();
let inflight: Promise<unknown> | null = null;
let state: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
let lastCount = -1;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
export const onFacesChange = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const faceFxState = () => state;
/** faces found on the last picture looked at (−1 = none looked at yet) */
export const lastFaceCount = () => lastCount;

const DETECT_MAX = 480;
function copyOf(source: CanvasImageSource, w: number, h: number) {
  const k = Math.min(1, DETECT_MAX / Math.max(w, h));
  const c = newCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  c.getContext('2d')!.drawImage(source, 0, 0, c.width, c.height);
  return c;
}
async function detect(c: HTMLCanvasElement): Promise<Norm[]> {
  if (state !== 'ready') state = 'loading';
  try {
    const { detectLandmarks } = await import('./faceRetouch');
    const l = await detectLandmarks(c);
    const was = state;
    state = 'ready';
    if (was !== 'ready') queueMicrotask(notify); // (the panel waits for the model to be ready)
    lastCount = l.length;
    return l.map((f) => {
      const o = new Float32Array(f.length * 2);
      f.forEach((p, i) => ((o[i * 2] = p.x), (o[i * 2 + 1] = p.y)));
      return o;
    });
  } catch (e) {
    state = 'error';
    notify();
    throw e;
  }
}
function insert(key: string, t: number, f: Norm[]) {
  const list = clips.get(key) ?? [];
  if (!clips.has(key)) clips.set(key, list);
  const i = list.findIndex((e) => e.t >= t);
  if (i >= 0 && Math.abs(list[i].t - t) < 1e-4) list[i].f = f;
  else list.splice(i < 0 ? list.length : i, 0, { t, f });
  if (list.length > 900) list.splice(0, list.length - 900);
}
function nearest(key: string, t: number, reach: number): Norm[] | null {
  const list = clips.get(key);
  if (!list?.length) return null;
  const i = list.findIndex((e) => e.t >= t);
  const a = i < 0 ? list[list.length - 1] : i > 0 ? list[i - 1] : null;
  const b = i >= 0 ? list[i] : null;
  if (a && b && b.t - a.t < reach * 2 && b.t > a.t) return lerpFaces(a.f, b.f, (t - a.t) / (b.t - a.t));
  const n = [a, b].filter((e): e is { t: number; f: Norm[] } => !!e && Math.abs(e.t - t) < reach).sort((x, y) => Math.abs(x.t - t) - Math.abs(y.t - t))[0];
  return n ? n.f : null;
}
const isStill = (key: string) => !key;

/**
 * The faces of this frame in w × h pixels, or null while they are being found (the frame is drawn plain meanwhile
 * and again when they are there). `key` = the video clip ('' = a picture), `t` = source seconds.
 */
export function facesFor(source: CanvasImageSource, w: number, h: number, key: string, t: number): FaceInfo[] | null {
  let found: Norm[] | null = null;
  if (isStill(key)) {
    found = stills.get(source as object) ?? null;
    if (!found && !stillBusy.has(source as object)) {
      stillBusy.add(source as object);
      // the photo is painted first: the first detection (~3 s on the S22's GPU, 80 ms after) held the opened photo
      // black that long (Rafa 25 Dec 2026); the effect appears when the faces are found
      setTimeout(() => {
        void detect(copyOf(source, w, h))
          .then((f) => (stills.set(source as object, f), notify()))
          .catch(() => stillBusy.delete(source as object));
      }, 500);
    }
  } else {
    found = nearest(key, t, 0.4);
    const close = nearest(key, t, 1 / 20);
    if (!close && !inflight) {
      const c = copyOf(source, w, h);
      inflight = detect(c)
        .then((f) => (insert(key, t, f), notify()))
        .catch(() => {})
        .finally(() => (inflight = null));
    }
  }
  if (found) lastCount = found.length;
  return found && found.map((f) => faceInfo(f, w, h));
}

/** the faces of a photo if they are found already ([] = none, null = not yet; the Efectos IA tiles) */
export function photoFaces(source: object, w: number, h: number): FaceInfo[] | null {
  const f = stills.get(source);
  return f ? f.map((x) => faceInfo(x, w, h)) : null;
}

/** Export: makes sure the faces of this exact frame are there (so the export draws what the preview showed). */
export async function facesReady(source: CanvasImageSource, w: number, h: number, key: string, t: number) {
  if (isStill(key)) {
    if (stills.has(source as object)) return;
    stills.set(source as object, await detect(copyOf(source, w, h)).catch(() => []));
    return;
  }
  if (nearest(key, t, 1 / 240)) return;
  const c = copyOf(source, w, h);
  while (inflight) await inflight;
  insert(key, t, await detect(c).catch(() => []));
}
/** Opens the face model before the first tap (never a download if it isn't on the device yet: that is on the tap). */
export function warmFaces() {
  void import('./faceRetouch').then((m) => m.isFaceModelCached()).then((here) => void (here && detect(newCanvas(64, 64)).catch(() => {})));
}

// ---------- warps on the GPU ----------
const VS = `#version 300 es
in vec2 pos; out vec2 uv;
void main(){ uv = vec2(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5); gl_Position = vec4(pos, 0.0, 1.0); }`;
const FS = `#version 300 es
precision highp float;
uniform sampler2D img; uniform vec2 res; uniform int n; uniform vec4 A[${MAX_WARPS}]; uniform vec4 B[${MAX_WARPS}]; uniform float time;
in vec2 uv; out vec4 col;
void main(){
  vec2 p = uv * res, q = p;
  for (int i = 0; i < ${MAX_WARPS}; i++) {
    if (i >= n) break;
    vec2 d = (p - A[i].xy) / A[i].zw; float r2 = dot(d, d);
    if (r2 >= 1.0) continue;
    float w = (1.0 - r2) * (1.0 - r2);
    vec2 s = B[i].xy * w;
    q -= (p - A[i].xy) * s / (1.0 + s);
    q.x += B[i].z * w * A[i].z * 0.12 * sin(p.y / A[i].w * 12.0 + time * 5.0);
  }
  col = texture(img, clamp(q / res, vec2(0.0), vec2(1.0)));
}`;
let gl: WebGL2RenderingContext | null | undefined;
let glCanvas: HTMLCanvasElement;
let prog: WebGLProgram;
let tex: WebGLTexture;
function glUp(): WebGL2RenderingContext | null {
  if (gl !== undefined) return gl;
  try {
    glCanvas = newCanvas(2, 2);
    const g = glCanvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true });
    if (!g) return (gl = null);
    const sh = (type: number, src: string) => {
      const s = g.createShader(type)!;
      g.shaderSource(s, src);
      g.compileShader(s);
      if (!g.getShaderParameter(s, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    prog = g.createProgram()!;
    g.attachShader(prog, sh(g.VERTEX_SHADER, VS));
    g.attachShader(prog, sh(g.FRAGMENT_SHADER, FS));
    g.linkProgram(prog);
    if (!g.getProgramParameter(prog, g.LINK_STATUS)) throw new Error('link');
    g.useProgram(prog);
    const buf = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, buf);
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
    const loc = g.getAttribLocation(prog, 'pos');
    g.enableVertexAttribArray(loc);
    g.vertexAttribPointer(loc, 2, g.FLOAT, false, 0, 0);
    tex = g.createTexture()!;
    g.bindTexture(g.TEXTURE_2D, tex);
    for (const [p, v] of [
      [g.TEXTURE_MIN_FILTER, g.LINEAR],
      [g.TEXTURE_MAG_FILTER, g.LINEAR],
      [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE],
      [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE],
    ])
      g.texParameteri(g.TEXTURE_2D, p, v);
    return (gl = g);
  } catch (e) {
    console.warn('face warp', e);
    return (gl = null);
  }
}
/** The frame warped by `items` (w × h), or null when WebGL2 isn't here (the frame is then drawn unwarped). */
function warp(src: CanvasImageSource, w: number, h: number, items: WarpItem[], t: number): HTMLCanvasElement | null {
  const g = glUp();
  if (!g) return null;
  if (glCanvas.width !== w || glCanvas.height !== h) (glCanvas.width = w), (glCanvas.height = h);
  g.viewport(0, 0, w, h);
  g.bindTexture(g.TEXTURE_2D, tex);
  g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, src as TexImageSource);
  const A = new Float32Array(MAX_WARPS * 4), B = new Float32Array(MAX_WARPS * 4);
  items.forEach((it, i) => {
    A.set([it[0], it[1], Math.max(1, it[2]), Math.max(1, it[3])], i * 4);
    B.set([it[4], it[5], it[6], 0], i * 4);
  });
  g.uniform2f(g.getUniformLocation(prog, 'res'), w, h);
  g.uniform1i(g.getUniformLocation(prog, 'n'), items.length);
  g.uniform4fv(g.getUniformLocation(prog, 'A'), A);
  g.uniform4fv(g.getUniformLocation(prog, 'B'), B);
  g.uniform1f(g.getUniformLocation(prog, 'time'), t);
  g.drawArrays(g.TRIANGLES, 0, 3);
  return glCanvas;
}

// ---------- drawing ----------
// (made on first use: the module is also loaded by tests in Node)
let out: HTMLCanvasElement, tmp: HTMLCanvasElement, tmp2: HTMLCanvasElement;
const canvases = () => void (out ??= newCanvas(1, 1), tmp ??= newCanvas(1, 1), tmp2 ??= newCanvas(1, 1));
type Ctx = CanvasRenderingContext2D;
const ctxOf = (c: HTMLCanvasElement, w: number, h: number) => {
  if (c.width !== w || c.height !== h) (c.width = w), (c.height = h);
  return c.getContext('2d')!;
};
/** 0…1, the same for the same (i, seed) */
const rnd = (i: number, seed = 0) => {
  const x = Math.sin(i * 127.1 + seed * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
function ovalPath(c: Ctx, f: FaceInfo, grow = 1) {
  c.beginPath();
  f.oval.forEach((q, i) => {
    const x = f.cx + (q.x - f.cx) * grow, y = f.cy + (q.y - f.cy) * grow;
    if (i) c.lineTo(x, y);
    else c.moveTo(x, y);
  });
  c.closePath();
}
function heartPath(c: Ctx, x: number, y: number, r: number) {
  c.beginPath();
  c.moveTo(x, y + r * 0.9);
  c.bezierCurveTo(x - r * 1.4, y, x - r * 0.8, y - r * 1.1, x, y - r * 0.35);
  c.bezierCurveTo(x + r * 0.8, y - r * 1.1, x + r * 1.4, y, x, y + r * 0.9);
  c.closePath();
}
function starPath(c: Ctx, x: number, y: number, r: number, rot = 0) {
  c.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = rot - Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? r * 0.45 : r;
    c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  c.closePath();
}
/** Draws in the head's own frame: origin above the forehead, x along the eyes, −y up, 1 unit = the face's size. */
function onHead(c: Ctx, f: FaceInfo, k: number, lift: number, draw: (c: Ctx, S: number) => void) {
  const S = f.size * (0.75 + 0.5 * k);
  c.save();
  c.translate(f.top.x + f.up.x * f.size * lift, f.top.y + f.up.y * f.size * lift);
  c.rotate(f.angle);
  c.scale(S, S);
  draw(c, S);
  c.restore();
}
/** text in the head's frame (fonts are sized in real pixels: tiny scaled fonts render badly) */
function headText(c: Ctx, S: number, s: string, x: number, y: number, px: number, fill: string, rot = 0) {
  c.save();
  c.scale(1 / S, 1 / S);
  c.translate(x * S, y * S);
  c.rotate(rot);
  c.font = `900 ${Math.max(6, px * S)}px system-ui, sans-serif`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.lineWidth = Math.max(2, px * S * 0.14);
  c.strokeStyle = '#1b1b2f';
  c.strokeText(s, 0, 0);
  c.fillStyle = fill;
  c.fillText(s, 0, 0);
  c.restore();
}
/** strokes a path 3 times (wide faint → white core): a glow without shadowBlur (slow on phones) */
function glowStroke(c: Ctx, color: string, width: number) {
  c.save();
  c.globalCompositeOperation = 'lighter';
  c.lineCap = 'round';
  c.lineJoin = 'round';
  for (const [wm, a, col] of [
    [4, 0.18, color],
    [2, 0.45, color],
    [0.7, 1, '#ffffff'],
  ] as [number, number, string][]) {
    c.globalAlpha = a;
    c.strokeStyle = col;
    c.lineWidth = width * wm;
    c.stroke();
  }
  c.restore();
}
/** the face cut out (its outline) of the picture drawn so far, in `tmp`; returns the box it was taken from */
function faceCrop(o: HTMLCanvasElement, f: FaceInfo, grow = 1.05) {
  const bw = Math.ceil(f.w * grow * 1.1), bh = Math.ceil(f.h * grow * 1.1);
  const bx = Math.round(f.cx - bw / 2), by = Math.round(f.cy - bh / 2);
  const t = ctxOf(tmp, Math.max(1, bw), Math.max(1, bh));
  t.globalCompositeOperation = 'source-over';
  t.clearRect(0, 0, bw, bh);
  t.drawImage(o, -bx, -by);
  t.globalCompositeOperation = 'destination-in';
  t.save();
  t.translate(-bx, -by);
  ovalPath(t, f, grow);
  t.fillStyle = '#000';
  t.fill();
  t.restore();
  t.globalCompositeOperation = 'source-over';
  return { bx, by, bw, bh };
}
function clipFace(c: Ctx, f: FaceInfo, grow: number, draw: () => void) {
  c.save();
  ovalPath(c, f, grow);
  c.clip();
  draw();
  c.restore();
}

function eyes(c: Ctx, id: string, f: FaceInfo, k: number, color: string, t: number, W: number, H: number) {
  const L = Math.hypot(W, H);
  const side = [
    { e: f.le, s: -1 },
    { e: f.re, s: 1 },
  ];
  const ax = Math.cos(f.angle), ay = Math.sin(f.angle);
  switch (id) {
    case 'eyeglow':
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (const { e } of side) {
        const r = f.eyeR * (2 + 5 * k) * (1 + 0.12 * Math.sin(t * 6));
        const g = c.createRadialGradient(e.x, e.y, 0, e.x, e.y, r);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.22, color);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        c.fillStyle = g;
        c.fillRect(e.x - r, e.y - r, r * 2, r * 2);
      }
      c.restore();
      break;
    case 'laser':
      for (const { e, s } of side) {
        // out to the side, a little down, following the head's tilt
        const a = Math.atan2(ay * s, ax * s) + s * 0.22;
        c.beginPath();
        c.moveTo(e.x, e.y);
        c.lineTo(e.x + Math.cos(a) * L, e.y + Math.sin(a) * L);
        glowStroke(c, color, f.eyeR * (0.35 + 0.9 * k) * (0.85 + 0.15 * Math.sin(t * 40 + s)));
      }
      eyes(c, 'eyeglow', f, k * 0.6, color, t, W, H);
      break;
    case 'lightning': {
      const seed = Math.floor(t * 8);
      for (const { e, s } of side)
        for (let b = 0; b < 3; b++) {
          const a = Math.atan2(ay * s, ax * s) + (b - 1) * 0.55 + (rnd(b + s * 7, seed) - 0.5) * 0.4;
          const len = f.size * (0.6 + 0.9 * k) * (0.6 + 0.4 * rnd(b, seed + 3));
          c.beginPath();
          c.moveTo(e.x, e.y);
          const n = 7;
          for (let i = 1; i <= n; i++) {
            const d = (len * i) / n, j = (rnd(i + b * 13 + s * 31, seed) - 0.5) * f.eyeR * 2.4;
            c.lineTo(e.x + Math.cos(a) * d - Math.sin(a) * j, e.y + Math.sin(a) * d + Math.cos(a) * j);
          }
          glowStroke(c, color, f.eyeR * 0.28);
        }
      eyes(c, 'eyeglow', f, k * 0.5, color, t, W, H);
      break;
    }
    case 'eyeglitch': {
      const seed = Math.floor(t * 12);
      for (const { e, s } of side) {
        const ew = Math.ceil(f.eyeR * 4), eh = Math.ceil(f.eyeR * 2.6);
        const x0 = Math.round(e.x - ew / 2), y0 = Math.round(e.y - eh / 2);
        const t2 = ctxOf(tmp2, Math.max(1, ew), Math.max(1, eh));
        t2.clearRect(0, 0, ew, eh);
        t2.drawImage(c.canvas, -x0, -y0);
        const n = 5;
        for (let i = 0; i < n; i++) {
          const dx = (rnd(i + s * 5, seed) - 0.5) * f.eyeR * 3 * k;
          c.drawImage(tmp2, 0, (eh * i) / n, ew, eh / n, x0 + dx, y0 + (eh * i) / n, ew, eh / n);
        }
        c.save();
        c.globalCompositeOperation = 'screen';
        c.globalAlpha = 0.55 + 0.3 * k;
        for (const [col, dx] of [
          ['#ff2a55', -1],
          ['#21e6ff', 1],
        ] as [string, number][]) {
          c.fillStyle = col;
          c.fillRect(x0 + dx * f.eyeR * 0.6 * k + (rnd(dx, seed) - 0.5) * f.eyeR, y0 + eh * rnd(dx + 9, seed) * 0.7, ew, eh * 0.25);
        }
        c.restore();
      }
      break;
    }
    case 'hearteyes':
      for (const { e, s } of side) {
        const r = f.eyeR * (1.6 + 1.4 * k) * (1 + 0.1 * Math.sin(t * 8 + s));
        heartPath(c, e.x, e.y, r);
        c.fillStyle = color;
        c.fill();
        c.lineWidth = r * 0.12;
        c.strokeStyle = '#ffffff';
        c.stroke();
        c.beginPath();
        c.ellipse(e.x - r * 0.35, e.y - r * 0.3, r * 0.18, r * 0.12, -0.6, 0, Math.PI * 2);
        c.fillStyle = 'rgba(255,255,255,0.85)';
        c.fill();
      }
      break;
    case 'spiral':
      for (const { e, s } of side) {
        const R = f.eyeR * (1.3 + 1.2 * k);
        c.beginPath();
        c.arc(e.x, e.y, R, 0, Math.PI * 2);
        c.fillStyle = '#ffffff';
        c.fill();
        c.beginPath();
        const turns = 3.5, rot = t * 6 * s;
        for (let i = 0; i <= 120; i++) {
          const u = i / 120, a = rot + u * turns * Math.PI * 2;
          c.lineTo(e.x + Math.cos(a) * R * u, e.y + Math.sin(a) * R * u);
        }
        c.lineWidth = R * 0.12;
        c.strokeStyle = '#1b1b2f';
        c.stroke();
      }
      break;
  }
}

function filterFace(c: Ctx, id: string, f: FaceInfo, k: number, color: string, t: number) {
  switch (id) {
    case 'pixel':
    case 'blurface': {
      const { bx, by, bw, bh } = faceCrop(c.canvas, f, 1.08);
      const block = id === 'pixel' ? Math.max(3, f.w * (0.03 + 0.08 * k)) : Math.max(2, f.w * (0.02 + 0.07 * k));
      const sw = Math.max(1, Math.round(bw / block)), sh = Math.max(1, Math.round(bh / block));
      const t2 = ctxOf(tmp2, sw, sh);
      t2.clearRect(0, 0, sw, sh);
      t2.imageSmoothingEnabled = true;
      t2.drawImage(c.canvas, bx, by, bw, bh, 0, 0, sw, sh);
      clipFace(c, f, 1.08, () => {
        c.imageSmoothingEnabled = id !== 'pixel';
        c.imageSmoothingQuality = 'high';
        c.drawImage(tmp2, bx, by, bw, bh);
        c.imageSmoothingEnabled = true;
      });
      break;
    }
    case 'invert':
      clipFace(c, f, 1.05, () => {
        c.globalCompositeOperation = 'difference';
        c.globalAlpha = 0.35 + 0.65 * k;
        c.fillStyle = '#ffffff';
        c.fillRect(f.cx - f.w, f.cy - f.h, f.w * 2, f.h * 2);
      });
      break;
    case 'alien':
      clipFace(c, f, 1.05, () => {
        c.globalCompositeOperation = 'color';
        c.globalAlpha = 0.5 + 0.45 * k;
        c.fillStyle = color;
        c.fillRect(f.cx - f.w, f.cy - f.h, f.w * 2, f.h * 2);
        c.globalCompositeOperation = 'multiply';
        c.globalAlpha = 0.25;
        c.fillRect(f.cx - f.w, f.cy - f.h, f.w * 2, f.h * 2);
      });
      for (const e of [f.le, f.re]) {
        const s = e === f.le ? -1 : 1;
        const r = f.eyeR * (1.4 + 1.2 * k);
        c.save();
        c.translate(e.x, e.y);
        c.rotate(f.angle + s * 0.45);
        c.beginPath();
        c.ellipse(0, 0, r * 1.25, r * 0.75, 0, 0, Math.PI * 2);
        c.fillStyle = '#0d0d14';
        c.fill();
        c.beginPath();
        c.ellipse(-r * 0.4 * s, -r * 0.25, r * 0.28, r * 0.16, 0, 0, Math.PI * 2);
        c.fillStyle = 'rgba(255,255,255,0.8)';
        c.fill();
        c.restore();
      }
      break;
    case 'thermal':
      clipFace(c, f, 1.1, () => {
        const g = c.createRadialGradient(f.cx, f.cy, 0, f.cx, f.cy, Math.max(f.w, f.h) * 0.6);
        g.addColorStop(0, '#fff23a');
        g.addColorStop(0.35, '#ff3b1f');
        g.addColorStop(0.7, '#c4199b');
        g.addColorStop(1, '#2a2bff');
        c.fillStyle = g;
        c.globalCompositeOperation = 'color';
        c.globalAlpha = 0.55 + 0.4 * k;
        c.fillRect(f.cx - f.w, f.cy - f.h, f.w * 2, f.h * 2);
        c.globalCompositeOperation = 'overlay';
        c.globalAlpha = 0.35;
        c.fillRect(f.cx - f.w, f.cy - f.h, f.w * 2, f.h * 2);
      });
      break;
    case 'multiface': {
      const { bx, by, bw, bh } = faceCrop(c.canvas, f, 1.02);
      const n = 4 + Math.round(k * 4);
      const R = f.size * 1.05;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + t * 0.5;
        const x = f.cx + Math.cos(a) * R, y = f.cy + Math.sin(a) * R * 0.85;
        const s = 0.55;
        c.drawImage(tmp, 0, 0, bw, bh, x - (bw * s) / 2, y - (bh * s) / 2, bw * s, bh * s);
      }
      void bx, void by;
      break;
    }
  }
}

const FLOWER_COLS = ['#ff7eb6', '#ffd23f', '#ffffff', '#b58cff', '#ff8a3d'];
function sticker(c: Ctx, id: string, f: FaceInfo, k: number, color: string, t: number) {
  switch (id) {
    case 'horns':
      onHead(c, f, k, -0.04, (c) => {
        for (const s of [-1, 1]) {
          c.beginPath();
          c.moveTo(s * 0.2, 0.04);
          c.quadraticCurveTo(s * 0.24, -0.2, s * 0.42, -0.36);
          c.quadraticCurveTo(s * 0.38, -0.12, s * 0.36, 0.02);
          c.closePath();
          const g = c.createLinearGradient(0, 0.04, 0, -0.36);
          g.addColorStop(0, '#8e0b16');
          g.addColorStop(1, '#ff3b30');
          c.fillStyle = g;
          c.fill();
          c.lineWidth = 0.014;
          c.strokeStyle = '#4a0008';
          c.stroke();
        }
      });
      break;
    case 'halo':
      onHead(c, f, k, 0.06, (c) => {
        c.beginPath();
        c.ellipse(0, -0.12 + Math.sin(t * 2) * 0.03, 0.36, 0.085, 0, 0, Math.PI * 2);
        glowStroke(c, color, 0.03);
      });
      break;
    case 'facehearts':
    case 'dizzy': {
      const n = id === 'facehearts' ? 7 : 5;
      onHead(c, f, k, 0, (c) => {
        const items = Array.from({ length: n }, (_, i) => {
          const a = (i / n) * Math.PI * 2 + t * (id === 'facehearts' ? 1.2 : 2.2);
          return { a, x: Math.cos(a) * 0.55, y: -0.12 + Math.sin(a) * 0.14, d: Math.sin(a) };
        }).sort((p, q) => p.d - q.d);
        for (const it of items) {
          const r = 0.07 * (0.75 + 0.35 * (it.d + 1) * 0.5);
          if (id === 'facehearts') {
            heartPath(c, it.x, it.y, r);
            c.fillStyle = color;
          } else {
            starPath(c, it.x, it.y, r * 1.2, it.a);
            c.fillStyle = '#ffd23f';
          }
          c.fill();
          c.lineWidth = 0.012;
          c.strokeStyle = id === 'facehearts' ? '#ffffff' : '#8a5a00';
          c.stroke();
        }
        if (id === 'dizzy')
          for (let b = 0; b < 2; b++) {
            const a = t * 2.2 + b * Math.PI + 0.6, x = Math.cos(a) * 0.62, y = -0.2 + Math.sin(a) * 0.1;
            const flap = Math.sin(t * 14 + b) * 0.025;
            c.beginPath();
            c.moveTo(x - 0.06, y - flap);
            c.quadraticCurveTo(x - 0.03, y - 0.04, x, y);
            c.quadraticCurveTo(x + 0.03, y - 0.04, x + 0.06, y - flap);
            c.lineWidth = 0.016;
            c.strokeStyle = '#3a6cff';
            c.lineCap = 'round';
            c.stroke();
          }
      });
      break;
    }
    case 'angry':
      clipFace(c, f, 1, () => {
        c.globalCompositeOperation = 'multiply';
        c.globalAlpha = 0.15 + 0.3 * k;
        c.fillStyle = '#ff4a3a';
        c.fillRect(f.cx - f.w, f.cy - f.h, f.w * 2, f.h * 2);
      });
      onHead(c, f, k, -0.02, (c) => {
        for (let i = 0; i < 7; i++) {
          const x = -0.36 + i * 0.12, hgt = (0.22 + 0.18 * (1 - Math.abs(x) / 0.4)) * (0.8 + 0.25 * Math.sin(t * 11 + i * 1.7));
          const sway = Math.sin(t * 7 + i) * 0.03;
          c.beginPath();
          c.moveTo(x - 0.08, 0.02);
          c.quadraticCurveTo(x - 0.08, -hgt * 0.5, x + sway, -hgt);
          c.quadraticCurveTo(x + 0.08, -hgt * 0.5, x + 0.08, 0.02);
          c.closePath();
          const g = c.createLinearGradient(0, 0.02, 0, -hgt);
          g.addColorStop(0, '#ff2d1a');
          g.addColorStop(0.5, '#ff8a1a');
          g.addColorStop(1, '#ffe14a');
          c.fillStyle = g;
          c.globalAlpha = 0.92;
          c.fill();
        }
        c.globalAlpha = 1;
        // the «cross vein» on the temple
        c.save();
        c.translate(0.36, 0.12);
        c.strokeStyle = '#e0151f';
        c.lineWidth = 0.022;
        c.lineCap = 'round';
        for (let i = 0; i < 4; i++) {
          c.rotate(Math.PI / 2);
          c.beginPath();
          c.moveTo(0.02, -0.05);
          c.quadraticCurveTo(0.02, -0.02, 0.05, -0.02);
          c.stroke();
        }
        c.restore();
      });
      break;
    case 'confused':
      onHead(c, f, k, 0, (c, S) => {
        [
          [-0.34, -0.12, 0.2],
          [0, -0.3, 0.27],
          [0.34, -0.1, 0.18],
        ].forEach(([x, y, px], i) => headText(c, S, '?', x, y + Math.sin(t * 3 + i * 2) * 0.03, px, ['#ffd23f', '#ffffff', '#7bdcff'][i], Math.sin(t * 2 + i) * 0.25));
      });
      break;
    case 'laugh':
      onHead(c, f, k, 0, (c, S) => {
        [
          [-0.5, 0.05, 0.16, -0.3],
          [0.5, 0.0, 0.18, 0.3],
          [0, -0.22, 0.2, 0],
        ].forEach(([x, y, px, r], i) => headText(c, S, 'JAJA', x, y - Math.abs(Math.sin(t * 6 + i * 1.3)) * 0.05, px, ['#ffd23f', '#ff7eb6', '#7bdcff'][i], r));
      });
      tears(c, f, k, t, true);
      break;
    case 'tears':
      tears(c, f, k, t, false);
      break;
    case 'flowers':
      onHead(c, f, k, -0.06, (c) => {
        const n = 7;
        for (let i = 0; i < n; i++) {
          const u = i / (n - 1) - 0.5, x = u * 0.95, y = 0.12 - 0.22 * (1 - 4 * u * u);
          const r = 0.07 * (1 + 0.15 * (i % 2)), rot = Math.sin(t * 1.5 + i) * 0.2;
          c.fillStyle = '#3fae5a';
          c.beginPath();
          c.ellipse(x + 0.06, y + 0.03, 0.05, 0.022, 0.5, 0, Math.PI * 2);
          c.fill();
          c.fillStyle = FLOWER_COLS[i % FLOWER_COLS.length];
          for (let p = 0; p < 5; p++) {
            const a = rot + (p / 5) * Math.PI * 2;
            c.beginPath();
            c.ellipse(x + Math.cos(a) * r * 0.6, y + Math.sin(a) * r * 0.6, r * 0.55, r * 0.33, a, 0, Math.PI * 2);
            c.fill();
          }
          c.beginPath();
          c.arc(x, y, r * 0.32, 0, Math.PI * 2);
          c.fillStyle = i % 5 === 1 ? '#ff8a3d' : '#ffd23f';
          c.fill();
        }
      });
      break;
    case 'music':
      onHead(c, f, k, 0, (c) => {
        const n = 5;
        for (let i = 0; i < n; i++) {
          const u = (t * 0.35 + i / n) % 1;
          const x = (i % 2 ? 1 : -1) * (0.35 + 0.12 * Math.sin(t * 2 + i)) + Math.sin(u * 6 + i) * 0.06;
          const y = 0.25 - u * 0.75;
          c.globalAlpha = Math.min(1, (1 - u) * 2.5, u * 6);
          c.fillStyle = c.strokeStyle = ['#ff7eb6', '#7bdcff', '#ffd23f', '#b58cff', '#3dffb4'][i];
          c.beginPath();
          c.ellipse(x, y, 0.05, 0.035, -0.4, 0, Math.PI * 2);
          c.fill();
          c.lineWidth = 0.014;
          c.beginPath();
          c.moveTo(x + 0.045, y);
          c.lineTo(x + 0.045, y - 0.16);
          c.quadraticCurveTo(x + 0.1, y - 0.12, x + 0.1, y - 0.07);
          c.stroke();
        }
        c.globalAlpha = 1;
      });
      break;
  }
}
/** drops running down from the eyes; `joy` = thrown out to the sides (laughing) */
function tears(c: Ctx, f: FaceInfo, k: number, t: number, joy: boolean) {
  const n = 5;
  const dn = { x: -f.up.x, y: -f.up.y }, side = { x: Math.cos(f.angle), y: Math.sin(f.angle) };
  for (const [e, s] of [
    [f.le, -1],
    [f.re, 1],
  ] as [P, number][]) {
    if (!joy) {
      c.beginPath();
      c.moveTo(e.x, e.y + f.eyeR * 0.5);
      c.lineTo(e.x + dn.x * f.size * 0.45, e.y + dn.y * f.size * 0.45);
      c.strokeStyle = 'rgba(140,210,255,0.5)';
      c.lineWidth = f.eyeR * 0.5 * (0.6 + 0.6 * k);
      c.lineCap = 'round';
      c.stroke();
    }
    for (let i = 0; i < n; i++) {
      const u = (t * (joy ? 1.4 : 0.9) + i / n) % 1;
      const r = f.eyeR * (0.35 + 0.35 * k) * (1 - u * 0.3);
      let x: number, y: number;
      if (joy) {
        // an arc out to the side
        const d = u * f.size * 0.6;
        x = e.x + side.x * s * d - f.up.x * (d * d) / f.size * 1.2 + f.up.x * d * 0.6;
        y = e.y + side.y * s * d - f.up.y * (d * d) / f.size * 1.2 + f.up.y * d * 0.6;
      } else {
        const d = u * f.size * 0.75;
        x = e.x + dn.x * d;
        y = e.y + f.eyeR + dn.y * d;
      }
      c.globalAlpha = Math.min(1, (1 - u) * 3);
      c.beginPath();
      c.moveTo(x - dn.x * r * 1.8, y - dn.y * r * 1.8);
      c.arc(x, y, r, 0, Math.PI * 2);
      c.fillStyle = '#7fd0ff';
      c.fill();
      c.beginPath();
      c.arc(x - r * 0.3, y - r * 0.3, r * 0.3, 0, Math.PI * 2);
      c.fillStyle = '#ffffff';
      c.fill();
    }
    c.globalAlpha = 1;
  }
}

const EYE_IDS = ['eyeglow', 'laser', 'lightning', 'eyeglitch', 'hearteyes', 'spiral'];
const FILTER_IDS = ['pixel', 'blurface', 'invert', 'alien', 'thermal', 'multiface'];

/**
 * One frame with a face effect: `src` = the frame (any size), drawn w × h; `faces` in w × h pixels ([] = none found
 * yet: the frame plain). `t` = the clip's own seconds. Returns a canvas w × h reused by the next call.
 */
export function drawFaceFx(fx: ClipAiFx, color: string, src: CanvasImageSource, faces: readonly FaceInfo[], w: number, h: number, t: number): HTMLCanvasElement {
  canvases();
  const c = ctxOf(out, w, h);
  c.globalCompositeOperation = 'source-over';
  c.globalAlpha = 1;
  const k = Math.max(0, Math.min(1, fx.intensity / 100));
  const items = WARP_IDS.includes(fx.id) ? warpItems(fx.id, faces, k) : [];
  const warped = items.length ? warp(src, w, h, items, t) : null;
  c.drawImage(warped ?? src, 0, 0, w, h);
  for (const f of faces) {
    if (EYE_IDS.includes(fx.id)) eyes(c, fx.id, f, k, color, t, w, h);
    else if (FILTER_IDS.includes(fx.id)) filterFace(c, fx.id, f, k, color, t);
    else sticker(c, fx.id, f, k, color, t);
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
  }
  return out;
}

/** A face drawn by code for the gallery tiles (no model needed): the picture and its face. */
let scene: { src: HTMLCanvasElement; face: FaceInfo } | null = null;
export function faceScene() {
  if (scene) return scene;
  const W = 200, H = 200;
  const src = newCanvas(W, H);
  const c = src.getContext('2d')!;
  const bg = c.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#5b6bd6');
  bg.addColorStop(1, '#2a2f5e');
  c.fillStyle = bg;
  c.fillRect(0, 0, W, H);
  const cx = 100, cy = 122, rx = 44, ry = 54;
  c.fillStyle = '#3a2a22'; // hair
  c.beginPath();
  c.ellipse(cx, cy - 12, rx + 8, ry + 4, 0, Math.PI, Math.PI * 2);
  c.fill();
  c.fillStyle = '#e9b48f'; // neck, shoulders, face
  c.fillRect(cx - 16, cy + 40, 32, 30);
  c.beginPath();
  c.ellipse(cx, H + 20, 80, 46, 0, 0, Math.PI * 2);
  c.fillStyle = '#f25f5c';
  c.fill();
  c.beginPath();
  c.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  c.fillStyle = '#f2c09b';
  c.fill();
  for (const ex of [cx - 17, cx + 17]) {
    c.beginPath();
    c.ellipse(ex, cy - 6, 8, 5, 0, 0, Math.PI * 2);
    c.fillStyle = '#ffffff';
    c.fill();
    c.beginPath();
    c.arc(ex, cy - 6, 3.4, 0, Math.PI * 2);
    c.fillStyle = '#2b1d16';
    c.fill();
  }
  c.beginPath();
  c.arc(cx, cy + 20, 12, 0.15 * Math.PI, 0.85 * Math.PI);
  c.lineWidth = 3;
  c.strokeStyle = '#a23a3a';
  c.stroke();
  const oval = Array.from({ length: 36 }, (_, i) => {
    const a = -Math.PI / 2 + (i / 36) * Math.PI * 2;
    return { x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry };
  });
  const face: FaceInfo = {
    cx,
    cy,
    w: rx * 2,
    h: ry * 2,
    angle: 0,
    size: ry * 2,
    top: { x: cx, y: cy - ry },
    chin: { x: cx, y: cy + ry },
    up: { x: 0, y: -1 },
    le: { x: cx - 17, y: cy - 6 },
    re: { x: cx + 17, y: cy - 6 },
    eyeR: 8,
    mouth: { x: cx, y: cy + 24 },
    mouthW: 24,
    mouthOpen: 3,
    oval,
  };
  return (scene = { src, face });
}
