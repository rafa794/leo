/**
 * «Avatar que habla»: mouth shapes from a voice, no AI. Runs once per clip (precomputed), so playback, scrub and export
 * only read a byte per frame. Energy says how open the mouth is; three rough spectral bands (low ≈ F1, mid ≈ F2, high =
 * hiss) pick one of a few visemes. Pure code (no DOM): tests/unit/lipSync.test.ts.
 */

export const enum Viseme {
  Rest = 0, // closed (silence, m / b / p)
  A = 1, // wide open
  E = 2, // spread, half open
  O = 3, // round
  U = 4, // small round
  S = 5, // teeth (s, f, ch)
}
export const LIP_FPS = 50;

const RATE = 16000;
const N = 512; // FFT size at 16 kHz = 32 ms window

/** Box-filter downsample to ~16 kHz (enough for speech bands). */
function downsample(pcm: Float32Array, sr: number): Float32Array {
  const k = Math.max(1, Math.round(sr / RATE));
  if (k === 1) return pcm;
  const out = new Float32Array(Math.floor(pcm.length / k));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (let j = 0; j < k; j++) s += pcm[i * k + j];
    out[i] = s / k;
  }
  return out;
}

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array) {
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
    const a = (-2 * Math.PI) / len;
    const wr = Math.cos(a);
    const wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j];
        const ui = im[i + j];
        const vr = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci;
        const vi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr;
        re[i + j] = ur + vr;
        im[i + j] = ui + vi;
        re[i + j + len / 2] = ur - vr;
        im[i + j + len / 2] = ui - vi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

/** Frame features: loudness (dB) and energy in the low / mid / high bands. */
export function features(pcm: Float32Array, sampleRate: number, fps = LIP_FPS) {
  const x = downsample(pcm, sampleRate);
  const sr = sampleRate / Math.max(1, Math.round(sampleRate / RATE));
  const hop = sr / fps;
  const frames = Math.max(0, Math.ceil(x.length / hop));
  const db = new Float32Array(frames);
  const lo = new Float32Array(frames);
  const mid = new Float32Array(frames);
  const hi = new Float32Array(frames);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const bin = (hz: number) => Math.min(N / 2, Math.round((hz / sr) * N));
  const [b0, b1, b2, b3, b4] = [bin(150), bin(900), bin(2500), bin(3500), bin(7800)];
  for (let f = 0; f < frames; f++) {
    const c = Math.round(f * hop);
    let e = 0;
    for (let i = 0; i < N; i++) {
      const v = x[c - N / 2 + i] ?? 0;
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
      re[i] = v * w;
      im[i] = 0;
      e += v * v;
    }
    db[f] = 10 * Math.log10(e / N + 1e-10);
    fft(re, im);
    const band = (a: number, b: number) => {
      let s = 0;
      for (let i = a; i < b; i++) s += re[i] * re[i] + im[i] * im[i];
      return s;
    };
    lo[f] = band(b0, b1);
    mid[f] = band(b1, b2);
    hi[f] = band(b3, b4);
  }
  return { db, lo, mid, hi };
}

const pct = (a: Float32Array, p: number) => {
  const s = Float32Array.from(a).sort();
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : -100;
};

/** One byte per frame: viseme << 5 | openness 0…31. */
export function analyzeLipSync(pcm: Float32Array, sampleRate: number, fps = LIP_FPS): Uint8Array {
  const { db, lo, mid, hi } = features(pcm, sampleRate, fps);
  const n = db.length;
  const top = pct(db, 0.95);
  const floor = Math.max(top - 34, -60); // quieter than this = silence (also absolute: under -60 dBFS)
  const vis = new Uint8Array(n);
  const open = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    if (db[f] < floor) continue;
    open[f] = Math.min(1, Math.max(0, (db[f] - floor) / 26));
    const total = lo[f] + mid[f] + hi[f] + 1e-12;
    const hiShare = hi[f] / total;
    const m2l = mid[f] / (lo[f] + 1e-12);
    if (hiShare > 0.42) vis[f] = Viseme.S;
    else if (m2l < 0.22) vis[f] = open[f] < 0.45 ? Viseme.U : Viseme.O;
    else if (m2l > 0.85) vis[f] = Viseme.E;
    else vis[f] = Viseme.A;
  }
  // openness: fast attack, slower release (lips don't snap shut)
  let o = 0;
  for (let f = 0; f < n; f++) {
    o = open[f] > o ? o + (open[f] - o) * 0.7 : o + (open[f] - o) * 0.4;
    open[f] = o < 0.04 ? 0 : o;
  }
  // shapes: majority of 5 frames, then each shape held at least 3 frames (60 ms) so the mouth doesn't flicker
  const sm = new Uint8Array(n);
  const cnt = new Uint8Array(6);
  for (let f = 0; f < n; f++) {
    cnt.fill(0);
    for (let j = Math.max(0, f - 2); j <= Math.min(n - 1, f + 2); j++) cnt[vis[j]]++;
    let best = vis[f];
    for (let v = 0; v < 6; v++) if (cnt[v] > cnt[best]) best = v;
    sm[f] = best;
  }
  for (let f = 1; f < n; f++) {
    let run = 1;
    while (f - run >= 0 && sm[f - run] === sm[f - 1]) run++;
    if (sm[f] !== sm[f - 1] && run - 1 < 3 && f >= 3) sm[f] = sm[f - 1];
  }
  const out = new Uint8Array(n);
  for (let f = 0; f < n; f++) {
    const v = open[f] === 0 ? Viseme.Rest : sm[f] || Viseme.A;
    out[f] = (v << 5) | Math.round(open[f] * 31);
  }
  return out;
}

/** The same track for a clip played at `speed` (frame i of the clip = source frame i × speed). */
export function retime(track: Uint8Array, speed: number): Uint8Array {
  if (Math.abs(speed - 1) < 1e-6) return track;
  const n = Math.floor(track.length / speed);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = track[Math.min(track.length - 1, Math.round(i * speed))];
  return out;
}

export function encodeMouth(track: Uint8Array): string {
  let s = '';
  for (let i = 0; i < track.length; i += 0x8000) s += String.fromCharCode(...track.subarray(i, i + 0x8000));
  return btoa(s);
}
export function decodeMouth(s: string): Uint8Array {
  const b = atob(s);
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

export interface MouthFrame {
  a: Viseme;
  b: Viseme;
  /** 0…1 from shape a to shape b */
  k: number;
  open: number;
}
/** Mouth at `t` seconds: the two nearest frames, blended (stateless, so preview = export). */
export function mouthAt(track: Uint8Array | null, t: number, fps = LIP_FPS): MouthFrame {
  if (!track?.length || t < 0) return { a: Viseme.Rest, b: Viseme.Rest, k: 0, open: 0 };
  const x = t * fps;
  const i = Math.floor(x);
  if (i >= track.length) return { a: Viseme.Rest, b: Viseme.Rest, k: 0, open: 0 };
  const p = track[i];
  const q = track[Math.min(track.length - 1, i + 1)];
  const k = x - i;
  return { a: p >> 5, b: q >> 5, k, open: ((p & 31) * (1 - k) + (q & 31) * k) / 31 };
}
