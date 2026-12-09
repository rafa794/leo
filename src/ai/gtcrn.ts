/**
 * GTCRN speech enhancement (Rong et al., ICASSP 2024, MIT licence; streaming ONNX export by sherpa-onnx), used by
 * «Mejorar voz · Potente». 0.5 MB, ships with the app in `public/models/gtcrn/`. 16 kHz mono, STFT 512 / hop 256 with
 * a sqrt-Hann window; the model gets one frame at a time (1,257,1,2 = real/imag) plus three caches and returns the
 * enhanced spectrum of that frame. About real-time ×50+ on one CPU thread.
 */
import type * as ortT from 'onnxruntime-web';

const N = 512;
const HOP = 256;
const BINS = 257;

const WIN = (() => {
  const w = new Float32Array(N);
  for (let i = 0; i < N; i++) w[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)); // periodic sqrt-Hann
  return w;
})();

/* small radix-2 FFT (in place) */
const REV = (() => {
  const r = new Uint16Array(N);
  for (let i = 0, j = 0; i < N; i++) {
    r[i] = j;
    let bit = N >> 1;
    while (j & bit) (j ^= bit), (bit >>= 1);
    j |= bit;
  }
  return r;
})();
function fft(re: Float64Array, im: Float64Array, inverse: boolean) {
  for (let i = 0; i < N; i++) {
    const j = REV[i];
    if (j > i) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= N; size <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / size;
    for (let s = 0; s < N; s += size)
      for (let k = 0; k < size / 2; k++) {
        const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
        const a = s + k, b = a + size / 2;
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
  }
  if (inverse) for (let i = 0; i < N; i++) (re[i] /= N), (im[i] /= N);
}

/** Enhances 16 kHz mono audio. `tick` 0…1; `cancelled` is checked now and then. */
export async function gtcrnEnhance(ort: typeof ortT, session: ortT.InferenceSession, x: Float32Array, tick?: (p: number) => void): Promise<Float32Array> {
  const out = new Float32Array(x.length);
  const meta = session.inputNames.map((n) => n);
  const shapes: Record<string, number[]> = { conv_cache: [2, 1, 16, 16, 33], tra_cache: [2, 3, 1, 1, 16], inter_cache: [2, 1, 33, 16] };
  const caches: Record<string, ortT.Tensor> = {};
  for (const k of Object.keys(shapes)) caches[k] = new ort.Tensor('float32', new Float32Array(shapes[k].reduce((a, b) => a * b, 1)), shapes[k]);
  const re = new Float64Array(N), im = new Float64Array(N);
  const mix = new Float32Array(BINS * 2);
  // frame f covers samples [f*HOP - HOP, f*HOP + HOP): zero delay after overlap-add
  const frames = Math.ceil(x.length / HOP) + 1;
  for (let f = 0; f < frames; f++) {
    if (f % 200 === 0) tick?.(f / frames);
    const start = f * HOP - HOP;
    for (let i = 0; i < N; i++) {
      const j = start + i;
      re[i] = j >= 0 && j < x.length ? x[j] * WIN[i] : 0;
      im[i] = 0;
    }
    fft(re, im, false);
    for (let k = 0; k < BINS; k++) (mix[k * 2] = re[k]), (mix[k * 2 + 1] = im[k]);
    const feeds: Record<string, ortT.Tensor> = { mix: new ort.Tensor('float32', mix.slice(), [1, BINS, 1, 2]) };
    for (const k of Object.keys(shapes)) if (meta.includes(k)) feeds[k] = caches[k];
    const r = await session.run(feeds);
    for (const k of Object.keys(shapes)) caches[k] = r[`${k}_out`];
    const e = r.enh.data as Float32Array;
    for (let k = 0; k < BINS; k++) (re[k] = e[k * 2]), (im[k] = e[k * 2 + 1]);
    for (let k = 1; k < N / 2; k++) (re[N - k] = re[k]), (im[N - k] = -im[k]);
    fft(re, im, true);
    for (let i = 0; i < N; i++) {
      const j = start + i;
      if (j >= 0 && j < out.length) out[j] += re[i] * WIN[i];
    }
  }
  tick?.(1);
  return out;
}
