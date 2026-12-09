/**
 * Audio auto-sync maths (pure, CPU, no dependencies), like DaVinci's «Auto Align Clips»: finds how far apart two
 * recordings of the same moment are (camera sound vs. an external microphone) by cross-correlating them.
 *  1. coarse: a 200 Hz «onset» envelope of each (log RMS of 5 ms windows minus its 0.5 s average — gain and
 *     microphone colour don't matter, words and claps do), correlated with an FFT over every possible offset;
 *  2. fine: the real waveforms at 8 kHz around that offset (±10 ms), to the sample.
 */

export const ENV_RATE = 200;
export const FINE_RATE = 8000;

/** Averages blocks of samples down to `rate` (a cheap low-pass + decimation). */
export function decimate(x: Float32Array, sr: number, rate: number): Float32Array {
  const f = sr / rate;
  const n = Math.floor(x.length / f);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * f);
    const b = Math.max(a + 1, Math.floor((i + 1) * f));
    let s = 0;
    for (let j = a; j < b; j++) s += x[j];
    out[i] = s / (b - a);
  }
  return out;
}

/** Onset envelope at ENV_RATE: log RMS per window, minus its local (0.5 s) mean, zero-mean overall. */
export function onsetEnvelope(x: Float32Array, sr: number): Float32Array {
  const win = sr / ENV_RATE;
  const n = Math.floor(x.length / win);
  const e = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * win);
    const b = Math.floor((i + 1) * win);
    let s = 0;
    for (let j = a; j < b; j++) s += x[j] * x[j];
    e[i] = Math.log(1e-6 + s / Math.max(1, b - a));
  }
  const half = Math.round(ENV_RATE * 0.25);
  const out = new Float32Array(n);
  // running mean with a prefix sum
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + e[i];
  let mean = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half);
    const b = Math.min(n, i + half + 1);
    out[i] = Math.max(0, e[i] - (pre[b] - pre[a]) / (b - a)); // only rises (attacks) count
    mean += out[i];
  }
  mean /= Math.max(1, n);
  for (let i = 0; i < n; i++) out[i] -= mean;
  return out;
}

/** In-place iterative radix-2 FFT (re / im arrays of the same power-of-two length). */
export function fft(re: Float64Array, im: Float64Array, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) (re[i] /= n), (im[i] /= n);
}

/**
 * Best lag k (in samples) with r[i + k] ≈ o[i], and how sure we are (normalized correlation, 0…1).
 * k > 0: o's content appears k samples later in r.
 */
export function bestLag(r: Float32Array, o: Float32Array): { lag: number; score: number } {
  let n = 1;
  while (n < r.length + o.length) n <<= 1;
  const ar = new Float64Array(n);
  const ai = new Float64Array(n);
  const br = new Float64Array(n);
  const bi = new Float64Array(n);
  ar.set(r);
  br.set(o);
  fft(ar, ai);
  fft(br, bi);
  for (let i = 0; i < n; i++) {
    // A · conj(B)
    const x = ar[i] * br[i] + ai[i] * bi[i];
    const y = ai[i] * br[i] - ar[i] * bi[i];
    ar[i] = x;
    ai[i] = y;
  }
  fft(ar, ai, true);
  let best = -Infinity;
  let lag = 0;
  for (let k = -(o.length - 1); k < r.length; k++) {
    const v = ar[(k + n) % n];
    // ignore offsets that leave less than 2 s overlapping
    const overlap = Math.min(r.length, k + o.length) - Math.max(0, k);
    if (overlap < ENV_RATE * 2) continue;
    if (v > best) {
      best = v;
      lag = k;
    }
  }
  let er = 0;
  let eo = 0;
  for (let i = 0; i < r.length; i++) er += r[i] * r[i];
  for (let i = 0; i < o.length; i++) eo += o[i] * o[i];
  return { lag, score: best / Math.sqrt(er * eo || 1) };
}

/** Refines a lag (FINE_RATE samples) within ±radius by direct correlation of the waveforms. */
export function refineLag(r: Float32Array, o: Float32Array, lag: number, radius: number, span = FINE_RATE * 12): number {
  // a window of o that overlaps r around the coarse lag
  const i0 = Math.max(0, -lag + radius);
  const i1 = Math.min(o.length, r.length - lag - radius, i0 + span);
  if (i1 - i0 < FINE_RATE) return lag;
  let best = -Infinity;
  let bestK = lag;
  for (let k = lag - radius; k <= lag + radius; k++) {
    let s = 0;
    for (let i = i0; i < i1; i++) s += r[i + k] * o[i];
    if (s > best) {
      best = s;
      bestK = k;
    }
  }
  return bestK;
}

/** Offset in seconds (o's moment u is r's moment u + offset) and confidence. */
export function findOffset(r: Float32Array, rSr: number, o: Float32Array, oSr: number): { offset: number; score: number } {
  const coarse = bestLag(onsetEnvelope(r, rSr), onsetEnvelope(o, oSr));
  const fr = decimate(r, rSr, FINE_RATE);
  const fo = decimate(o, oSr, FINE_RATE);
  const k = refineLag(fr, fo, Math.round((coarse.lag / ENV_RATE) * FINE_RATE), Math.round(FINE_RATE * 0.012));
  return { offset: k / FINE_RATE, score: coarse.score };
}
