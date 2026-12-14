/**
 * «Iluminación» of video clips, drawn per frame in one small WebGL2 pass (same maths as the photo Retrato «Luz de
 * cara», lib/portraitLight.ts): each face is a rounded shape lit by up to two coloured lights; the rest of the picture
 * can be dimmed a little and tinted. Returns null when WebGL2 is missing (the clip is then drawn without the light).
 */
import type { FaceAt } from './faceTrack';

export const MAX_FACES = 4;
export interface LightRig {
  /** light 1 / 2: direction in the face's axes (right, down, towards us) and colour × strength */
  l1: [number, number, number];
  c1: [number, number, number];
  l2: [number, number, number];
  c2: [number, number, number];
  spec: number;
  /** how much darker the picture away from the faces gets (0…1) */
  dark: number;
  /** a colour cast over the whole picture and how much */
  tint: [number, number, number];
  tintAmt: number;
}

const VS = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
uniform sampler2D src;
uniform vec2 size;
uniform int nFaces;
uniform vec4 fA[${MAX_FACES}]; // ox, oy, rx, ry (pixels)
uniform vec3 fB[${MAX_FACES}]; // down.x, down.y, weight
uniform vec3 l1, c1, l2, c2, tint;
uniform float spec, dark, tintAmt, faceAmt;
out vec4 o;
void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  vec4 s = texture(src, p / size);
  vec3 col = s.rgb;
  float m = 0.0, halo = 0.0;
  vec3 n = vec3(0.0, 0.0, 1.0);
  for (int i = 0; i < ${MAX_FACES}; i++) {
    if (i >= nFaces) break;
    vec2 d = p - fA[i].xy;
    vec2 dn = fB[i].xy, rt = vec2(dn.y, -dn.x);
    float u = dot(d, rt) / fA[i].z, v = dot(d, dn) / fA[i].w;
    float r = sqrt(u * u + v * v);
    float mi = (1.0 - smoothstep(0.82, 1.12, r)) * fB[i].z;
    halo = max(halo, (1.0 - smoothstep(0.7, 2.4, r)) * fB[i].z);
    if (mi > m) {
      m = mi;
      n = normalize(vec3(u, v, sqrt(max(0.05, 1.0 - min(1.0, r * r)))));
    }
  }
  float d1 = max(0.0, dot(n, l1)), d2 = max(0.0, dot(n, l2));
  vec3 k = c1 * d1 + c2 * d2;
  vec3 lit = col + col * k + (1.0 - col) * k * 0.25 + c1 * pow(d1, 12.0) * spec;
  col = mix(col, lit, m);
  // a little of the light spills round the face (hair, shoulders)
  col += (halo - m) * max(0.0, halo - m) * col * (c1 + c2) * 0.6;
  col *= 1.0 - dark * faceAmt * (1.0 - halo);
  float tl = max(0.05, dot(tint, vec3(0.3, 0.59, 0.11)));
  col = mix(col, col * tint / tl, tintAmt);
  o = vec4(clamp(col, 0.0, 1.0), s.a);
}`;

interface G {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  prog: WebGLProgram;
  tex: WebGLTexture;
  u: Record<string, WebGLUniformLocation | null>;
}
let GG: G | null | undefined;

function setup(): G | null {
  if (GG !== undefined) return GG;
  GG = null;
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true });
  if (!gl) return null;
  const sh = (type: number, srcText: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, srcText);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
    return s;
  };
  try {
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const u: G['u'] = {};
    for (const n of ['src', 'size', 'nFaces', 'fA', 'fB', 'l1', 'c1', 'l2', 'c2', 'tint', 'spec', 'dark', 'tintAmt', 'faceAmt'])
      u[n] = gl.getUniformLocation(prog, n);
    canvas.addEventListener('webglcontextlost', () => (GG = undefined));
    GG = { canvas, gl, prog, tex, u };
  } catch (e) {
    console.warn('Iluminación GPU', e);
  }
  return GG;
}

/**
 * The picture `img` drawn at w × h with the light on the faces (faces in units of the picture width, as in
 * FaceTrack). The returned canvas is reused: draw it before the next call.
 */
export function relightGL(img: TexImageSource, w: number, h: number, faces: readonly FaceAt[], rig: LightRig): HTMLCanvasElement | null {
  const g = setup();
  if (!g || w < 2 || h < 2) return null;
  const { gl, u } = g;
  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  if (w > max || h > max) return null;
  try {
    if (g.canvas.width !== w) g.canvas.width = w;
    if (g.canvas.height !== h) g.canvas.height = h;
    gl.viewport(0, 0, w, h);
    gl.useProgram(g.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, g.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.uniform1i(u.src, 0);
    gl.uniform2f(u.size, w, h);
    const fs = faces.slice(0, MAX_FACES);
    const A = new Float32Array(MAX_FACES * 4), B = new Float32Array(MAX_FACES * 3);
    let amt = 0;
    fs.forEach((f, i) => {
      A.set([f.x * w, f.y * w, Math.max(1, f.rx * w), Math.max(1, f.ry * w)], i * 4);
      // tilt 0 = upright: down points along +y
      B.set([-Math.sin(f.angle), Math.cos(f.angle), f.w], i * 3);
      amt = Math.max(amt, f.w);
    });
    gl.uniform1i(u.nFaces, fs.length);
    gl.uniform4fv(u.fA, A);
    gl.uniform3fv(u.fB, B);
    gl.uniform3fv(u.l1, rig.l1);
    gl.uniform3fv(u.c1, rig.c1);
    gl.uniform3fv(u.l2, rig.l2);
    gl.uniform3fv(u.c2, rig.c2);
    gl.uniform3fv(u.tint, rig.tint);
    gl.uniform1f(u.spec, rig.spec);
    gl.uniform1f(u.dark, rig.dark);
    gl.uniform1f(u.tintAmt, rig.tintAmt);
    gl.uniform1f(u.faceAmt, amt);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return g.canvas;
  } catch (e) {
    console.warn('Iluminación GPU', e);
    return null;
  }
}

/** The same light for Android's native export (NativeShader.java): faces per output frame in `dyn`, 30 values each. */
export function relightNative(frames: readonly (readonly FaceAt[])[], fps: number, rig: LightRig) {
  const dyn: number[] = [];
  for (const faces of frames) {
    const fs = faces.slice(0, MAX_FACES);
    const A = new Array<number>(MAX_FACES * 4).fill(0), B = new Array<number>(MAX_FACES * 3).fill(0);
    fs.forEach((f, i) => {
      [f.x, f.y, Math.max(1e-4, f.rx), Math.max(1e-4, f.ry)].forEach((v, k) => (A[i * 4 + k] = v));
      [-Math.sin(f.angle), Math.cos(f.angle), f.w].forEach((v, k) => (B[i * 3 + k] = v));
    });
    dyn.push(...A, ...B, fs.length, Math.max(0, ...fs.map((f) => f.w)));
  }
  // (Media3's textures have y up; faces come in units of the picture width)
  const fs = FS.replace('texture(src, p / size)', 'texture(src, vec2(p.x / size.x, 1.0 - p.y / size.y))')
    .replace('p - fA[i].xy', 'p - fA[i].xy * size.x').replace('/ fA[i].z', '/ (fA[i].z * size.x)').replace('/ fA[i].w', '/ (fA[i].w * size.x)');
  const calls = [
    ['3f', 'l1', ...rig.l1], ['3f', 'c1', ...rig.c1], ['3f', 'l2', ...rig.l2], ['3f', 'c2', ...rig.c2], ['3f', 'tint', ...rig.tint],
    ['1f', 'spec', rig.spec], ['1f', 'dark', rig.dark], ['1f', 'tintAmt', rig.tintAmt],
  ];
  return { vs: VS, fs, calls, dyn, dynFps: fps };
}
