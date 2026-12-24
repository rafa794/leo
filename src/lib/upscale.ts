/**
 * "Nitidez al ampliar": when a clip is shown bigger than its own pixels (zoomed in, a 720p video in a 4K project…),
 * the part on screen is enlarged with AMD FidelityFX Super Resolution 1 (FSR 1, MIT licence — credited in Licencias):
 *  - EASU: edge-adaptive upscaling (12 texels per pixel; lines and edges stay clean instead of blurry steps),
 *  - RCAS: a light sharpening that doesn't ring or boost noise.
 * No AI and no waiting: two small WebGL2 passes, made for integrated graphics, the same in the preview and the export.
 * Only the visible part of the clip is processed. The shaders are a port of ffx_fsr1.h (the 12-tap kernel is read
 * with texelFetch, since WebGL has no textureGather). Colours stay premultiplied, so transparent pictures work too.
 */

const VS = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const COMMON = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D tex;
out vec4 o;
vec4 T(ivec2 q) { return texelFetch(tex, clamp(q, ivec2(0), textureSize(tex, 0) - 1), 0); }
float L(vec3 c) { return c.g + 0.5 * (c.r + c.b); }
`;

const EASU = `${COMMON}
uniform vec2 org;  // the region's top-left corner, in source texels
uniform vec2 scl;  // source texels per output pixel
uniform float oh;  // output height
void setF(inout vec2 dir, inout float len, float w, float lA, float lB, float lC, float lD, float lE) {
  float lenX = max(abs(lD - lC), abs(lC - lB));
  float dirX = lD - lB;
  dir.x += dirX * w;
  lenX = clamp(abs(dirX) / max(lenX, 1e-5), 0.0, 1.0);
  len += lenX * lenX * w;
  float lenY = max(abs(lE - lC), abs(lC - lA));
  float dirY = lE - lA;
  dir.y += dirY * w;
  lenY = clamp(abs(dirY) / max(lenY, 1e-5), 0.0, 1.0);
  len += lenY * lenY * w;
}
void tap(inout vec4 aC, inout float aW, vec2 off, vec2 dir, vec2 len, float lob, float clp, vec4 c) {
  vec2 v = vec2(dot(off, dir), dot(off, vec2(-dir.y, dir.x))) * len;
  float d2 = min(dot(v, v), clp);
  float wB = 0.4 * d2 - 1.0;
  float wA = lob * d2 - 1.0;
  wB *= wB;
  wA *= wA;
  wB = 1.5625 * wB - 0.5625;
  float w = wB * wA;
  aC += c * w;
  aW += w;
}
void main() {
  // output pixel (top-down) → position in the source
  vec2 ip = vec2(gl_FragCoord.x, oh - gl_FragCoord.y);
  vec2 pp = org + ip * scl - 0.5;
  vec2 fp = floor(pp);
  pp -= fp;
  ivec2 f0 = ivec2(fp);
  //    b c
  //  e f g h
  //  i j k l
  //    n o
  vec4 bC = T(f0 + ivec2(0, -1)), cC = T(f0 + ivec2(1, -1));
  vec4 eC = T(f0 + ivec2(-1, 0)), fC = T(f0), gC = T(f0 + ivec2(1, 0)), hC = T(f0 + ivec2(2, 0));
  vec4 iC = T(f0 + ivec2(-1, 1)), jC = T(f0 + ivec2(0, 1)), kC = T(f0 + ivec2(1, 1)), lC = T(f0 + ivec2(2, 1));
  vec4 nC = T(f0 + ivec2(0, 2)), oC = T(f0 + ivec2(1, 2));
  float bL = L(bC.rgb), cL = L(cC.rgb), eL = L(eC.rgb), fL = L(fC.rgb), gL = L(gC.rgb), hL = L(hC.rgb);
  float iL = L(iC.rgb), jL = L(jC.rgb), kL = L(kC.rgb), lL = L(lC.rgb), nL = L(nC.rgb), oL = L(oC.rgb);
  vec2 dir = vec2(0.0);
  float len = 0.0;
  setF(dir, len, (1.0 - pp.x) * (1.0 - pp.y), bL, eL, fL, gL, jL);
  setF(dir, len, pp.x * (1.0 - pp.y), cL, fL, gL, hL, kL);
  setF(dir, len, (1.0 - pp.x) * pp.y, fL, iL, jL, kL, nL);
  setF(dir, len, pp.x * pp.y, gL, jL, kL, lL, oL);
  vec2 dir2 = dir * dir;
  float dirR = dir2.x + dir2.y;
  bool zro = dirR < (1.0 / 32768.0);
  dirR = zro ? 1.0 : inversesqrt(dirR);
  dir.x = zro ? 1.0 : dir.x;
  dir *= dirR;
  len = len * 0.5;
  len *= len;
  float stretch = dot(dir, dir) / max(abs(dir.x), abs(dir.y));
  vec2 len2 = vec2(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
  float lob = 0.5 - 0.29 * len;
  float clp = 1.0 / lob;
  vec4 mn4 = min(min(fC, gC), min(jC, kC));
  vec4 mx4 = max(max(fC, gC), max(jC, kC));
  vec4 aC = vec4(0.0);
  float aW = 0.0;
  tap(aC, aW, vec2(0.0, -1.0) - pp, dir, len2, lob, clp, bC);
  tap(aC, aW, vec2(1.0, -1.0) - pp, dir, len2, lob, clp, cC);
  tap(aC, aW, vec2(-1.0, 1.0) - pp, dir, len2, lob, clp, iC);
  tap(aC, aW, vec2(0.0, 1.0) - pp, dir, len2, lob, clp, jC);
  tap(aC, aW, vec2(0.0, 0.0) - pp, dir, len2, lob, clp, fC);
  tap(aC, aW, vec2(-1.0, 0.0) - pp, dir, len2, lob, clp, eC);
  tap(aC, aW, vec2(1.0, 1.0) - pp, dir, len2, lob, clp, kC);
  tap(aC, aW, vec2(2.0, 1.0) - pp, dir, len2, lob, clp, lC);
  tap(aC, aW, vec2(2.0, 0.0) - pp, dir, len2, lob, clp, hC);
  tap(aC, aW, vec2(1.0, 0.0) - pp, dir, len2, lob, clp, gC);
  tap(aC, aW, vec2(1.0, 2.0) - pp, dir, len2, lob, clp, oC);
  tap(aC, aW, vec2(0.0, 2.0) - pp, dir, len2, lob, clp, nC);
  // normalize and de-ring (never outside the 4 nearest texels)
  o = min(mx4, max(mn4, aC / aW));
}`;

const RCAS = `${COMMON}
uniform float sharp; // exp2(-stops): 1 = strongest
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy);
  vec4 e4 = T(q);
  vec3 e = e4.rgb;
  vec3 b = T(q + ivec2(0, 1)).rgb, d = T(q + ivec2(-1, 0)).rgb, f = T(q + ivec2(1, 0)).rgb, h = T(q + ivec2(0, -1)).rgb;
  float bL = L(b), dL = L(d), eL = L(e), fL = L(f), hL = L(h);
  // noise detection: less sharpening where it would only boost grain
  float nz = 0.25 * (bL + dL + fL + hL) - eL;
  float rng = max(max(max(bL, dL), max(fL, hL)), eL) - min(min(min(bL, dL), min(fL, hL)), eL);
  nz = clamp(abs(nz) / max(rng, 1e-5), 0.0, 1.0);
  nz = -0.5 * nz + 1.0;
  vec3 mn4 = min(min(b, d), min(f, h));
  vec3 mx4 = max(max(b, d), max(f, h));
  float a = max(e4.a, 1e-5); // premultiplied: the colour's own ceiling is its alpha
  vec3 hitMin = mn4 / (4.0 * mx4 + 1e-5);
  vec3 hitMax = (a - mx4) / (4.0 * mn4 - 4.0 * a - 1e-5);
  vec3 lobeRGB = max(-hitMin, hitMax);
  float lobe = max(-0.1875, min(max(lobeRGB.r, max(lobeRGB.g, lobeRGB.b)), 0.0)) * sharp;
  lobe *= nz;
  vec3 c = (lobe * (b + d + h + f) + e) / (4.0 * lobe + 1.0);
  o = vec4(clamp(c, 0.0, e4.a), e4.a);
}`;

/** How much sharpening RCAS adds (stops: 0 = most). */
const SHARP_STOPS = 0.25;
/** Below this enlargement the plain picture is used (FSR only pays off when pixels are really stretched). */
export const UPSCALE_FROM = 1.15;
const MAX_SIDE = 4096;

class UpscalePass {
  canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private easu: WebGLProgram | null = null;
  private rcas: WebGLProgram | null = null;
  private src: WebGLTexture | null = null;
  private mid: WebGLTexture | null = null;
  private fb: WebGLFramebuffer | null = null;
  private midSize = [0, 0];
  private u: Record<string, WebGLUniformLocation | null> = {};
  failed = false;
  /** frames enlarged with FSR (diagnostics / tests) */
  count = 0;

  private init() {
    if (this.gl || this.failed) return !!this.gl;
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: true, antialias: false });
    if (!gl) {
      this.failed = true;
      return false;
    }
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const program = (fs: string) => {
      const p = gl.createProgram()!;
      gl.attachShader(p, sh(gl.VERTEX_SHADER, VS));
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
      gl.bindAttribLocation(p, 0, 'p');
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
      return p;
    };
    this.easu = program(EASU);
    this.rcas = program(RCAS);
    for (const n of ['org', 'scl', 'oh']) this.u[n] = gl.getUniformLocation(this.easu, n);
    this.u.sharp = gl.getUniformLocation(this.rcas, 'sharp');
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const texture = () => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      return t;
    };
    this.src = texture();
    this.mid = texture();
    this.fb = gl.createFramebuffer();
    this.canvas = canvas;
    this.gl = gl;
    return true;
  }

  /**
   * Gives back the memory of a big one-off run (photo «Mejorar»): the picture, the middle texture and the canvas
   * otherwise stay at the photo's size for good (~3 × 48 MB for 12 MP), which made the editor lag and run out of memory
   * on a Galaxy S22. The next run sizes them again.
   */
  release() {
    const gl = this.gl;
    if (!gl || !this.canvas) return;
    for (const t of [this.src, this.mid]) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    this.midSize = [1, 1];
    this.canvas.width = this.canvas.height = 1;
  }

  /**
   * Enlarges the region (rx, ry, rw, rh) of `image` (in its own pixels) to ow × oh pixels.
   * Returns the canvas holding it, or null (no WebGL2, or too big): then the caller draws the plain picture.
   */
  run(image: CanvasImageSource, rx: number, ry: number, rw: number, rh: number, ow: number, oh: number): HTMLCanvasElement | null {
    ow = Math.round(ow);
    oh = Math.round(oh);
    if (ow < 2 || oh < 2 || ow > MAX_SIDE || oh > MAX_SIDE || rw <= 0 || rh <= 0) return null;
    try {
      if (!this.init()) return null;
    } catch (e) {
      console.warn('Leo: FSR upscale disabled', e);
      this.failed = true;
      return null;
    }
    const gl = this.gl!;
    try {
      // the picture
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.src);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image as TexImageSource);
      // EASU → the middle texture
      if (this.midSize[0] !== ow || this.midSize[1] !== oh) {
        gl.bindTexture(gl.TEXTURE_2D, this.mid);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, ow, oh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        this.midSize = [ow, oh];
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.mid, 0);
        gl.bindTexture(gl.TEXTURE_2D, this.src);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
      gl.viewport(0, 0, ow, oh);
      gl.useProgram(this.easu);
      gl.uniform1i(gl.getUniformLocation(this.easu!, 'tex'), 0);
      gl.uniform2f(this.u.org, rx, ry);
      gl.uniform2f(this.u.scl, rw / ow, rh / oh);
      gl.uniform1f(this.u.oh, oh);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      // RCAS → the canvas
      if (this.canvas!.width !== ow || this.canvas!.height !== oh) {
        this.canvas!.width = ow;
        this.canvas!.height = oh;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, ow, oh);
      gl.useProgram(this.rcas);
      gl.bindTexture(gl.TEXTURE_2D, this.mid);
      gl.uniform1i(gl.getUniformLocation(this.rcas!, 'tex'), 0);
      gl.uniform1f(this.u.sharp, Math.pow(2, -SHARP_STOPS));
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      this.count++;
      return this.canvas;
    } catch (e) {
      console.warn('Leo: FSR upscale failed', e);
      this.failed = true;
      return null;
    }
  }
}

export const upscalePass = new UpscalePass();
