import { MAKEUP_FS } from './makeupGL';
import { lipLow, type LipFinish } from './makeup';

/**
 * «Maquillar a mano» lips while the finger moves, on the GPU (Rafa 26 Dec: the JS pass ran at ~12 fps): the photo box under
 * the mouth is uploaded once, the stroke layer every frame, and one shader puts it on as lipstick — the same maths as
 * the lift's lipstickLayer (relief = lightness / its box-blurred lightness, made once per stroke box), so live = lifted.
 */
const FS = `#version 300 es
precision highp float;
uniform sampler2D uPic, uT, uLow;
uniform float uAmt, uR;
uniform int uFin;
out vec4 o;
${MAKEUP_FS.slice(MAKEUP_FS.indexOf('float lum('), MAKEUP_FS.indexOf('vec3 lipstick('))}
vec3 lipK(vec3 col, float shade, vec3 C, float amt, int fin) {
  vec3 orig = col; float dark = 1.0 - ss(0.04, 0.2, lum(C));
  float s = clamp(1.0 + (shade - 1.0) * (1.0 - 0.7 * dark), 0.35, 1.9);
  col = pigment(col, s, C, amt * (0.94 + 0.05 * dark), fin == 1 ? 0.55 : fin == 2 ? 0.95 : 0.8);
  if (fin == 0) col += (orig - col) * (0.4 * ss(1.12, 1.6, s) * amt);
  else if (fin == 2) col += (1.0 - col) * (0.75 * ss(1.04, 1.4, s) * amt);
  else { float l = lum(col), k = 0.5 * ss(1.1, 1.5, s) * amt; col += (l * 0.97 - col) * k * 0.3; }
  return col;
}
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy);
  vec4 t = texelFetch(uT, q, 0);
  float a = clamp(uAmt * t.a, 0.0, 1.0);
  if (a < 0.002) { o = vec4(0.0); return; }
  vec3 col = texelFetch(uPic, q, 0).rgb, C = t.rgb; // straight (not premultiplied) colour, like getImageData
  float lo = texelFetch(uLow, q, 0).r;
  if (lo < 0.0) { o = vec4(0.0); return; } // outside the photo: the lift draws nothing there
  // shown only as much as it covers (premultiplied): where the lipstick is faint the photo under it shows, no rim
  float w = clamp(a * 4.0, 0.0, 1.0);
  o = vec4(clamp(lipK(col, lum(col) / max(0.03, lo), C, a, uFin), 0.0, 1.0) * w, w);
}`;
const VS = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

let S: { cv: HTMLCanvasElement; gl: WebGL2RenderingContext; prog: WebGLProgram; tPic: WebGLTexture; tT: WebGLTexture; tLow: WebGLTexture; u: Record<string, WebGLUniformLocation | null>; key: string; pic: unknown } | null = null;

function setup(cv: HTMLCanvasElement) {
  if (S?.cv === cv) return S;
  const gl = cv.getContext('webgl2', { premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true });
  if (!gl) return null;
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'lipLiveGL');
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(at);
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  const tex = (unit: number) => {
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    return t;
  };
  const tPic = tex(0), tT = tex(1), tLow = tex(2);
  const u = Object.fromEntries(['uPic', 'uT', 'uLow', 'uAmt', 'uFin'].map((n) => [n, gl.getUniformLocation(prog, n)]));
  gl.uniform1i(u.uPic, 0);
  gl.uniform1i(u.uT, 1);
  gl.uniform1i(u.uLow, 2);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); // row 0 = the bottom, like gl_FragCoord
  S = { cv, gl, prog, tPic, tT, tLow, u, key: '', pic: null };
  return S;
}

/** Draws the lipstick for `l` (a layer at x0, y0 in picture px) into `cv`, placed over the picture in % of padW × padH.
 *  false = no WebGL2: the caller draws on the 2D path. */
export function lipLiveGL(cv: HTMLCanvasElement, pic: HTMLCanvasElement, padW: number, padH: number, l: { layer: HTMLCanvasElement; x0: number; y0: number; finish: LipFinish; r: number }, amt: number): boolean {
  let s: typeof S;
  try {
    s = setup(cv);
  } catch {
    return false;
  }
  if (!s) return false;
  const { gl, u } = s;
  const x = Math.round(l.x0), y = Math.round(l.y0), W = l.layer.width, H = l.layer.height;
  if (cv.width !== W || cv.height !== H) (cv.width = W), (cv.height = H);
  const st = cv.style;
  st.inset = 'auto';
  st.left = `${(x / padW) * 100}%`;
  st.top = `${(y / padH) * 100}%`;
  st.width = `${(W / padW) * 100}%`;
  st.height = `${(H / padH) * 100}%`;
  const key = `${x},${y},${W},${H}`;
  gl.activeTexture(gl.TEXTURE0);
  if (s.key !== key || s.pic !== pic) {
    // the photo under the layer's box, once per stroke box (outside the photo = transparent, never drawn)
    const box = document.createElement('canvas');
    box.width = W;
    box.height = H;
    box.getContext('2d')!.drawImage(pic, -x, -y);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, box);
    // the relief's low light over the part inside the photo, exactly as lipstickLayer does it on lifting; -1 = outside
    const cx = Math.max(0, -x), cy = Math.max(0, -y), cw = Math.min(W, pic.width - x) - cx, ch = Math.min(H, pic.height - y) - cy;
    const low = new Float32Array(W * H).fill(-1);
    if (cw > 0 && ch > 0) {
      const a = lipLow(box.getContext('2d')!.getImageData(cx, cy, cw, ch).data, cw, ch, l.r);
      for (let r = 0; r < ch; r++) low.set(a.subarray(r * cw, (r + 1) * cw), (H - 1 - (cy + r)) * W + cx); // rows bottom-up
    }
    gl.activeTexture(gl.TEXTURE2);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, W, H, 0, gl.RED, gl.FLOAT, low);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    s.key = key;
    s.pic = pic;
  }
  gl.activeTexture(gl.TEXTURE1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, l.layer);
  gl.viewport(0, 0, W, H);
  gl.uniform1f(u.uAmt, amt);
  gl.uniform1i(u.uFin, ['satin', 'matte', 'gloss'].indexOf(l.finish));
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  return true;
}
