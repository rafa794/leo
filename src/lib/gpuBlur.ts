// Separable box blur on the GPU (WebGL2, float textures), synchronous: a drop-in for the CPU blurs of the face masks /
// makeup maps (`blurRaster` in faceMesh.ts, `boxBlur` in makeup.ts), which took ~1 s of the main thread the first time
// Maquillaje opened (profile on the S22, 22 Dec). Same maths as the CPU: clamped edges, `iters` passes of a
// (2·rad+1) box per axis, rows first then columns, optional rounding after each axis (blurRaster's Uint8 store).
// Returns false when the GPU can't do it (no WebGL2 / float render targets / lost context): the caller runs the CPU.

type G = { gl: WebGL2RenderingContext; prog: WebGLProgram; tex: WebGLTexture[]; fb: WebGLFramebuffer[]; u: Record<string, WebGLUniformLocation | null>; w: number; h: number };

let g: G | null | undefined;

const VS = `#version 300 es
void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.0-1.0,0.0,1.0);}`;
const FS = `#version 300 es
precision highp float;precision highp int;
uniform highp sampler2D src;uniform int rad;uniform ivec2 dir;uniform ivec2 size;uniform int rnd;
out vec4 o;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy);float s=0.0;
  for(int k=-rad;k<=rad;k++){ivec2 q=clamp(p+dir*k,ivec2(0),size-1);s+=texelFetch(src,q,0).r;}
  float v=s/float(2*rad+1);
  if(rnd==1)v=floor(v+0.5);
  o=vec4(v,0.0,0.0,1.0);
}`;

function setup(): G | null {
  if (g !== undefined) return g;
  g = null;
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('orion.gpuBlur') === '0') return null;
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    const gl = c.getContext('webgl2', { antialias: false, depth: false, stencil: false, premultipliedAlpha: false }) as WebGL2RenderingContext | null;
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) return null;
    const sh = (t: number, s: string) => {
      const x = gl.createShader(t)!;
      gl.shaderSource(x, s);
      gl.compileShader(x);
      return x;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
    gl.useProgram(prog);
    const tex = [gl.createTexture()!, gl.createTexture()!];
    const fb = [gl.createFramebuffer()!, gl.createFramebuffer()!];
    const u: G['u'] = {};
    for (const n of ['src', 'rad', 'dir', 'size', 'rnd']) u[n] = gl.getUniformLocation(prog, n);
    gl.uniform1i(u.src, 0);
    gl.activeTexture(gl.TEXTURE0);
    g = { gl, prog, tex, fb, u, w: 0, h: 0 };
  } catch {
    g = null;
  }
  return g;
}

/** Compiles the shader now (a cold compile cost ~0.7 s in the opening profile): call it when a photo opens. */
export const warmGpuBlur = () => void setup();

function size(G: G, w: number, h: number) {
  const { gl } = G;
  if (G.w === w && G.h === h) return;
  for (let i = 0; i < 2; i++) {
    gl.bindTexture(gl.TEXTURE_2D, G.tex[i]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, w, h, 0, gl.RED, gl.FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, G.fb[i]);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, G.tex[i], 0);
  }
  G.w = w;
  G.h = h;
}

let out = new Float32Array(0);

/**
 * Blurs `data` (w × h, one channel) in place. `round`: round after each axis (as a Uint8 store does). Small pictures
 * stay on the CPU: the synchronous read-back waits for the GPU (≥ ~16 ms on a Galaxy S22), more than the CPU blur of
 * anything under ~300 × 300 (the look tiles' 160 × 160 masks: ~3–8 ms). False → not done, run the CPU path.
 */
export function gpuBoxBlur(data: Float32Array | Uint8Array, w: number, h: number, rad: number, iters: number, round: boolean): boolean {
  if (rad < 1 || w * h < 90_000) return false;
  const G = setup();
  if (!G || G.gl.isContextLost()) return false;
  const { gl, u } = G;
  try {
    size(G, w, h);
    const src = data instanceof Float32Array ? data : Float32Array.from(data);
    gl.bindTexture(gl.TEXTURE_2D, G.tex[0]);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED, gl.FLOAT, src);
    gl.useProgram(G.prog);
    gl.viewport(0, 0, w, h);
    gl.uniform1i(u.rad, rad);
    gl.uniform2i(u.size, w, h);
    let cur = 0;
    for (const [dx, dy] of [[1, 0], [0, 1]]) {
      gl.uniform2i(u.dir, dx, dy);
      for (let it = 0; it < iters; it++) {
        gl.uniform1i(u.rnd, round && it === iters - 1 ? 1 : 0);
        gl.bindTexture(gl.TEXTURE_2D, G.tex[cur]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, G.fb[1 - cur]);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        cur = 1 - cur;
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, G.fb[cur]);
    if (out.length < w * h * 4) out = new Float32Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, out);
    if (gl.getError() !== gl.NO_ERROR) return false;
    for (let i = 0, n = w * h; i < n; i++) data[i] = out[i * 4];
    return true;
  } catch {
    return false;
  }
}

// debug / phone checks (compare against the CPU blur)
if (typeof window !== 'undefined') (window as unknown as { __orionGpuBlur: typeof gpuBoxBlur }).__orionGpuBlur = gpuBoxBlur;
