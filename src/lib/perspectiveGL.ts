/**
 * «Perspectiva» on the GPU: the same map as `warpCanvas` (geometry.ts) — each result pixel's centre goes through the
 * homography and is read bilinearly, clamped at the edges — as one WebGL2 pass. The CPU loop read the whole picture
 * back and cost ~0.8 s a step on the S22 (22 redraws/s while dragging «Vertical»). Null when there is no WebGL2 or
 * the picture is bigger than a texture: the caller keeps the CPU loop.
 */
const VS = `#version 300 es
in vec2 p;
out vec2 n;
void main() { n = vec2(p.x, -p.y); gl_Position = vec4(p, 0.0, 1.0); }`;
// n: the result pixel in −1…1 (y down, like the CPU loop); the source read at the same point the CPU loop reads
const FS = `#version 300 es
precision highp float;
in vec2 n;
uniform sampler2D src;
uniform mat3 H;
out vec4 o;
void main() {
  vec3 q = H * vec3(n, 1.0);
  vec2 s = (q.xy / q.z + 1.0) * 0.5;
  o = texture(src, s);
}`;

let G: { canvas: HTMLCanvasElement; gl: WebGL2RenderingContext; tex: WebGLTexture; H: WebGLUniformLocation | null } | null | undefined;

function setup() {
  if (G !== undefined) return G;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: true, antialias: false });
    if (!gl) return (G = null);
    const sh = (type: number, code: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, code);
      gl.compileShader(s);
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    const tex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(gl.getUniformLocation(prog, 'src'), 0);
    canvas.addEventListener('webglcontextlost', () => (G = undefined));
    return (G = { canvas, gl, tex, H: gl.getUniformLocation(prog, 'H') });
  } catch (e) {
    console.warn('perspective: WebGL2 not available', e);
    return (G = null);
  }
}

/** `src` warped by `H` (row-major 3×3, result → source in −1…1) into `out` (a 2D canvas of the same size), or false. */
export function warpPerspectiveGL(src: HTMLCanvasElement, H: number[], out: HTMLCanvasElement): boolean {
  const g = setup();
  if (!g) return false;
  const { gl, canvas } = g;
  const w = src.width, h = src.height;
  if (Math.max(w, h) > (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number)) return false;
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  if (gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h) return false;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, g.tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  // GLSL mat3 is column-major: transpose the row-major homography
  gl.uniformMatrix3fv(g.H, false, [H[0], H[3], H[6], H[1], H[4], H[7], H[2], H[5], H[8]]);
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  if (gl.isContextLost()) return false; // (no getError: it waits for the GPU)
  const ctx = out.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(canvas, 0, 0);
  return true;
}

/** A closed tool / a saved picture: the full-size canvas and texture back to 1 × 1. */
export function shrinkPerspectiveGL() {
  const g = G;
  if (!g) return;
  g.gl.bindTexture(g.gl.TEXTURE_2D, g.tex);
  g.gl.texImage2D(g.gl.TEXTURE_2D, 0, g.gl.RGBA8, 1, 1, 0, g.gl.RGBA, g.gl.UNSIGNED_BYTE, null);
  g.canvas.width = g.canvas.height = 1;
}

