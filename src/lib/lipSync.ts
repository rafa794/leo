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

/** Spanish-ish text → one mouth shape per syllable (its vowel), and whether it starts with closed lips (m, b, p). */
export function textSyllables(text: string): { v: Viseme; closed: boolean; teeth: boolean }[] {
  const t = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const out: { v: Viseme; closed: boolean; teeth: boolean }[] = [];
  const re = /([^aeiouy\s\d.,;:!?¡¿"'()-]*)([aeiouy]+)/g;
  for (const m of t.matchAll(re)) {
    const cons = m[1];
    const vow = m[2];
    // diphthongs: the open vowel wins (ai → a, ue → e)
    const main = /a/.test(vow) ? 'a' : /o/.test(vow) ? 'o' : /e/.test(vow) ? 'e' : /u/.test(vow) && vow.length === 1 ? 'u' : 'i';
    const v = main === 'a' ? Viseme.A : main === 'o' ? Viseme.O : main === 'u' ? Viseme.U : Viseme.E;
    out.push({ v, closed: /[mbpv]$/.test(cons), teeth: /(f|s|z|ch|c|x|j|g)$/.test(cons) });
  }
  return out;
}

/**
 * One byte per frame: viseme << 5 | openness 0…31. The mouth opens on each SYLLABLE (a peak of loudness) and closes
 * between syllables, like real speech, instead of following the raw loudness (which left it half open and jittery).
 * The shape of each syllable comes from `text` when we know what is said (typed voices), else from the spectrum.
 */
export function analyzeLipSync(pcm: Float32Array, sampleRate: number, fps = LIP_FPS, text?: string): Uint8Array {
  const { db, lo, mid, hi } = features(pcm, sampleRate, fps);
  const n = db.length;
  const top = pct(db, 0.95);
  const floor = Math.max(top - 34, -60);
  // loudness 0…1, lightly smoothed (3 frames)
  const e = new Float32Array(n);
  for (let f = 0; f < n; f++) e[f] = Math.min(1, Math.max(0, (db[f] - floor) / 30));
  const s = new Float32Array(n);
  for (let f = 0; f < n; f++) s[f] = ((e[f - 1] ?? e[f]) + 2 * e[f] + (e[f + 1] ?? e[f])) / 4;
  // syllable nuclei: local maxima, at least 90 ms apart, with a dip between them
  const minGap = Math.round(0.09 * fps);
  const peaks: number[] = [];
  for (let f = 1; f < n - 1; f++) {
    if (s[f] < 0.18 || s[f] < s[f - 1] || s[f] < s[f + 1]) continue;
    const last = peaks[peaks.length - 1];
    if (last !== undefined && f - last < minGap) {
      if (s[f] > s[last]) peaks[peaks.length - 1] = f;
      continue;
    }
    if (last !== undefined) {
      let dip = 1;
      for (let j = last; j <= f; j++) dip = Math.min(dip, s[j]);
      if (dip > Math.min(s[last], s[f]) * 0.85) {
        if (s[f] > s[last]) peaks[peaks.length - 1] = f;
        continue;
      }
    }
    peaks.push(f);
  }
  // each syllable: a smooth open–close bump between the troughs around it
  const open = new Float32Array(n);
  const shape = new Uint8Array(n);
  const syl = text ? textSyllables(text) : [];
  const shapeAt = (f: number): Viseme => {
    const total = lo[f] + mid[f] + hi[f] + 1e-12;
    const m2l = mid[f] / (lo[f] + 1e-12);
    if (hi[f] / total > 0.42) return Viseme.S;
    if (m2l < 0.22) return s[f] < 0.45 ? Viseme.U : Viseme.O;
    return m2l > 0.85 ? Viseme.E : Viseme.A;
  };
  for (let k = 0; k < peaks.length; k++) {
    const p = peaks[k];
    let a = p;
    while (a > 0 && s[a - 1] > 0.04 && s[a - 1] <= s[a] && (k === 0 || a - 1 > peaks[k - 1])) a--;
    let b = p;
    while (b < n - 1 && s[b + 1] > 0.04 && s[b + 1] <= s[b] && (k === peaks.length - 1 || b + 1 < peaks[k + 1])) b++;
    a = Math.max(a - 2, p - Math.round(0.2 * fps)); // lips start moving ~40 ms before the sound
    b = Math.min(b, p + Math.round(0.22 * fps));
    // which syllable of the text this is (peaks and syllables rarely count the same: spread them evenly)
    const sy = syl.length ? syl[Math.min(syl.length - 1, Math.floor((k * syl.length) / peaks.length))] : null;
    const v = sy ? sy.v : shapeAt(p);
    const amp = 0.45 + 0.55 * s[p];
    for (let f = a; f <= b; f++) {
      const x = f < p ? (f - a + 1) / (p - a + 1) : 1 - (f - p) / (b - p + 1);
      const val = amp * Math.sin((Math.PI / 2) * Math.max(0, x)) ** 2; // sharper: lips really close between syllables
      if (val > open[f]) {
        open[f] = val;
        // the consonant that opens the syllable: lips shut (m b p) or teeth (f s) for its first frames
        shape[f] = sy && f < p && f - a < 2 ? (sy.closed ? Viseme.Rest : sy.teeth ? Viseme.S : v) : v;
        if (sy?.closed && f < p && f - a < 2) open[f] = 0;
      }
    }
  }
  const out = new Uint8Array(n);
  for (let f = 0; f < n; f++) {
    const o = open[f] < 0.06 ? 0 : open[f];
    out[f] = ((o === 0 ? Viseme.Rest : shape[f] || Viseme.A) << 5) | Math.round(o * 31);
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
