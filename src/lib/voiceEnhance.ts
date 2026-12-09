/**
 * «Mejorar voz»: the studio-voice DSP chain (pure TypeScript, no Web Audio, so it runs in a worker and in unit tests).
 * Input / output: 48 kHz channels. Order:
 *   high-pass 80 Hz → gentle expander (tames room tail / reverb between words) → EQ (less mud, more presence and air)
 *   → de-esser → compressor → loudness normalisation to −14 LUFS (BS.1770, gated) → peak limiter at −1 dBFS.
 * The denoise step (RNNoise, plus GTCRN in «Potente») runs before this, in `ai/voice.worker.ts`.
 */

export const ENHANCE_SR = 48000;
export const TARGET_LUFS = -14;
const CEILING = 10 ** (-1 / 20);

type Coefs = [number, number, number, number, number]; // b0 b1 b2 a1 a2 (normalised)

function biquad(type: 'hp' | 'lp' | 'peak' | 'highshelf', f: number, q: number, gainDb = 0, sr = ENHANCE_SR): Coefs {
  const w = (2 * Math.PI * f) / sr;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const A = 10 ** (gainDb / 40);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  if (type === 'hp') [b0, b1, b2, a0, a1, a2] = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha];
  else if (type === 'lp') [b0, b1, b2, a0, a1, a2] = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha];
  else if (type === 'peak') [b0, b1, b2, a0, a1, a2] = [1 + alpha * A, -2 * cos, 1 - alpha * A, 1 + alpha / A, -2 * cos, 1 - alpha / A];
  else {
    const s = 2 * Math.sqrt(A) * alpha;
    [b0, b1, b2] = [A * (A + 1 + (A - 1) * cos + s), -2 * A * (A - 1 + (A + 1) * cos), A * (A + 1 + (A - 1) * cos - s)];
    [a0, a1, a2] = [A + 1 - (A - 1) * cos + s, 2 * (A - 1 - (A + 1) * cos), A + 1 - (A - 1) * cos - s];
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

/** Runs a biquad over x (new array). */
export function filter(x: Float32Array, c: Coefs): Float32Array {
  const [b0, b1, b2, a1, a2] = c;
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    const o = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = v; y2 = y1; y1 = o;
    y[i] = o;
  }
  return y;
}

const coef = (ms: number, sr = ENHANCE_SR) => Math.exp(-1 / ((ms / 1000) * sr));
const db = (v: number) => 20 * Math.log10(Math.max(v, 1e-9));

/** Linked detector: the loudest channel per sample. */
function detector(chs: Float32Array[]) {
  const n = chs[0].length;
  const d = new Float32Array(n);
  for (const c of chs) for (let i = 0; i < n; i++) d[i] = Math.max(d[i], Math.abs(c[i]));
  return d;
}

/** Envelope (peak follower) of |x|. */
function envelope(abs: Float32Array, attackMs: number, releaseMs: number) {
  const a = coef(attackMs), r = coef(releaseMs);
  const e = new Float32Array(abs.length);
  let v = 0;
  for (let i = 0; i < abs.length; i++) {
    const x = abs[i];
    v = x > v ? a * v + (1 - a) * x : r * v + (1 - r) * x;
    e[i] = v;
  }
  return e;
}

/** Downward expander: quiet parts (room tail, hiss between words) go down up to `range` dB. */
export function expander(chs: Float32Array[], range = 12): Float32Array[] {
  const env = envelope(detector(chs), 2, 80);
  // noise floor ≈ 15th percentile of 50 ms blocks
  const B = ENHANCE_SR / 20;
  const blocks: number[] = [];
  for (let i = 0; i + B <= env.length; i += B) {
    let s = 0;
    for (let k = i; k < i + B; k++) s += env[k];
    blocks.push(s / B);
  }
  if (blocks.length < 4) return chs;
  blocks.sort((a, b) => a - b);
  const floorDb = db(blocks[Math.floor(blocks.length * 0.15)]);
  const thr = Math.min(floorDb + 10, db(blocks[blocks.length - 1]) - 20);
  const ga = coef(5), gr = coef(60);
  let g = 1;
  return chs.map((c, ci) => {
    const out = new Float32Array(c.length);
    if (ci === 0) g = 1;
    for (let i = 0; i < c.length; i++) {
      const l = db(env[i]);
      const red = l < thr ? Math.max(-range, (l - thr) * 1) : 0; // 2:1 below the threshold
      const target = 10 ** (red / 20);
      g = target < g ? ga * g + (1 - ga) * target : gr * g + (1 - gr) * target;
      out[i] = c[i] * g;
    }
    return out;
  });
}

/** Tone: cut mud at 300 Hz, presence at 3.5 kHz, a little air above 10 kHz. */
export function voiceEq(x: Float32Array) {
  let y = filter(x, biquad('peak', 300, 1, -2.5));
  y = filter(y, biquad('peak', 3500, 0.9, 3));
  return filter(y, biquad('highshelf', 10000, 0.7, 2));
}

/** De-esser: when the 5 kHz+ band dominates (an «s»), only that band goes down (up to −8 dB). */
export function deEss(chs: Float32Array[]): Float32Array[] {
  const hpc = biquad('hp', 5000, 0.7);
  const highs = chs.map((c) => filter(c, hpc));
  const hiEnv = envelope(detector(highs), 1, 40);
  const fullEnv = envelope(detector(chs), 1, 40);
  const n = chs[0].length;
  const gain = new Float32Array(n);
  const ga = coef(1), gr = coef(50);
  let g = 1;
  for (let i = 0; i < n; i++) {
    const ratio = hiEnv[i] / Math.max(fullEnv[i], 1e-9);
    let target = 1;
    if (ratio > 0.45 && hiEnv[i] > 0.01) target = Math.max(10 ** (-8 / 20), 0.45 / ratio);
    g = target < g ? ga * g + (1 - ga) * target : gr * g + (1 - gr) * target;
    gain[i] = g;
  }
  return chs.map((c, ci) => {
    const h = highs[ci];
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = c[i] + (gain[i] - 1) * h[i];
    return out;
  });
}

/** Compressor: −20 dBFS threshold, 3:1, soft knee, evens out loud and quiet words. */
export function compress(chs: Float32Array[], thrDb = -20, ratio = 3): Float32Array[] {
  const env = envelope(detector(chs), 10, 120);
  const knee = 6;
  return chs.map((c) => {
    const out = new Float32Array(c.length);
    for (let i = 0; i < c.length; i++) {
      const over = db(env[i]) - thrDb;
      let red = 0;
      if (over > knee / 2) red = over * (1 / ratio - 1);
      else if (over > -knee / 2) red = ((1 / ratio - 1) * (over + knee / 2) ** 2) / (2 * knee);
      out[i] = c[i] * 10 ** (red / 20);
    }
    return out;
  });
}

/** Integrated loudness (LUFS) per ITU-R BS.1770-4 (K-weighting, 400 ms blocks, absolute + relative gates). 48 kHz. */
export function loudness(chs: Float32Array[]): number {
  // K-weighting at 48 kHz (coefficients from the standard)
  const shelf: Coefs = [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585];
  const hp: Coefs = [1, -2, 1, -1.99004745483398, 0.99007225036621];
  const k = chs.map((c) => filter(filter(c, shelf), hp));
  const B = Math.round(0.4 * ENHANCE_SR), step = B / 4;
  const z: number[] = [];
  for (let i = 0; i + B <= k[0].length; i += step) {
    let s = 0;
    for (const c of k) for (let j = i; j < i + B; j++) s += c[j] * c[j];
    z.push(s / B);
  }
  if (!z.length) return -Infinity;
  const L = (p: number) => -0.691 + 10 * Math.log10(Math.max(p, 1e-12));
  const abs = z.filter((p) => L(p) > -70);
  if (!abs.length) return -Infinity;
  const rel = L(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const gated = abs.filter((p) => L(p) > rel);
  return L(gated.reduce((a, b) => a + b, 0) / gated.length);
}

/** Peak limiter with 5 ms look-ahead: no sample goes over −1 dBFS. */
export function limit(chs: Float32Array[], ceiling = CEILING): Float32Array[] {
  const d = detector(chs);
  const n = d.length;
  const g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = d[i] > ceiling ? ceiling / d[i] : 1;
  const ramp = 1 / (0.005 * ENHANCE_SR);
  for (let i = n - 2; i >= 0; i--) g[i] = Math.min(g[i], g[i + 1] + ramp); // attack before the peak
  const r = coef(60);
  for (let i = 1; i < n; i++) g[i] = Math.min(g[i], r * g[i - 1] + (1 - r)); // smooth release
  return chs.map((c) => {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = c[i] * g[i];
    return out;
  });
}

/** The whole studio chain after denoising. `tick` gets 0…1. */
export function enhanceChain(input: Float32Array[], tick?: (p: number) => void): Float32Array[] {
  if (!input.length || !input[0].length) return input;
  const hpc = biquad('hp', 80, 0.707);
  let chs = input.map((c) => filter(filter(c, hpc), hpc));
  tick?.(0.15);
  chs = expander(chs);
  tick?.(0.3);
  chs = chs.map(voiceEq);
  tick?.(0.45);
  chs = deEss(chs);
  tick?.(0.6);
  chs = compress(chs);
  tick?.(0.75);
  const L = loudness(chs);
  if (Number.isFinite(L)) {
    const gain = 10 ** (Math.min(24, TARGET_LUFS - L) / 20);
    for (const c of chs) for (let i = 0; i < c.length; i++) c[i] *= gain;
  }
  tick?.(0.9);
  chs = limit(chs);
  tick?.(1);
  return chs;
}

/* ---------- 48 kHz ↔ 16 kHz (exact factor 3) for the GTCRN model ---------- */

function sincTaps(len = 96) {
  const fc = 7600 / ENHANCE_SR; // cutoff below 8 kHz
  const h = new Float32Array(len);
  const m = (len - 1) / 2;
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const t = i - m;
    const s = t === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * t) / (Math.PI * t);
    h[i] = s * (0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (len - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (len - 1)));
    sum += h[i];
  }
  for (let i = 0; i < len; i++) h[i] /= sum;
  return h;
}
const TAPS = sincTaps();
const HALF = (TAPS.length - 1) / 2;

/** Zero-phase low-pass at 7.6 kHz, evaluated at sample positions `at` of x. */
function lowpassAt(x: Float32Array, i: number) {
  let s = 0;
  const start = Math.ceil(i - HALF);
  for (let j = start; j <= i + HALF; j++) if (j >= 0 && j < x.length) s += x[j] * TAPS[Math.round(j - i + HALF)];
  return s;
}

export function down3(x: Float32Array): Float32Array {
  const out = new Float32Array(Math.ceil(x.length / 3));
  for (let i = 0; i < out.length; i++) out[i] = lowpassAt(x, i * 3);
  return out;
}

export function up3(x: Float32Array, length: number): Float32Array {
  const z = new Float32Array(length);
  for (let i = 0; i < x.length && i * 3 < length; i++) z[i * 3] = x[i] * 3;
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) out[i] = lowpassAt(z, i);
  return out;
}

/** High band (above ~7.5 kHz) of a 48 kHz signal: what the 16 kHz model can't see, taken from the RNNoise voice. */
export function highBand(x: Float32Array): Float32Array {
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = x[i] - lowpassAt(x, i);
  return out;
}
