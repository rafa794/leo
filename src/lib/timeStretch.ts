/**
 * Speed without the "chipmunk" voice: changes how long a sound lasts while keeping its pitch (WSOLA —
 * waveform-similarity overlap-add, the classic method behind most editors' "keep pitch").
 * The sound is cut into 40 ms grains that overlap by half; each grain is taken from around where it should come from
 * and nudged (±8 ms) to the spot whose waveform best continues the previous one, so voices don't warble.
 * The search runs on a decimated mono copy, so a minute of 48 kHz stereo takes well under a second on a modest CPU.
 * Used by the export mix and by the voice-effect preview; plain <video> playback uses the browser's own
 * `preservesPitch`, which does the same job.
 */

/**
 * Stretches the channels so they last `1 / rate` as long (rate 2 = twice as fast, half as long), same pitch.
 * Returns new arrays of round(length / rate) samples.
 */
export function stretchChannels(input: Float32Array[], sampleRate: number, rate: number): Float32Array<ArrayBuffer>[] {
  const nIn = input[0]?.length ?? 0;
  const nOut = Math.max(1, Math.round(nIn / rate));
  const N = 2 * Math.round(sampleRate * 0.02); // grain: 40 ms
  if (Math.abs(rate - 1) < 1e-4 || nIn < N * 2) return input.map((ch) => resample(ch, nOut)); // too short to matter
  const Hs = N / 2; // grains are laid every 20 ms…
  const Ha = Hs * rate; // …taken every 20 ms × rate from the source
  const tol = Math.round(sampleRate * 0.008);
  const D = sampleRate >= 32000 ? 4 : 2; // decimation for the similarity search
  const nd = Math.floor(nIn / D);
  const mono = new Float32Array(nd);
  for (const ch of input) for (let i = 0; i < nd; i++) mono[i] += ch[i * D];

  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N); // periodic Hann: halves sum to 1
  const out = input.map(() => new Float32Array(nOut + N));
  const norm = new Float32Array(nOut + N);
  const L = Math.floor(Hs / D); // compared length (decimated)
  const last = nIn - N; // the last grain start that fits
  let prev = 0;
  for (let k = 0; k * Hs < nOut; k++) {
    const s = k * Hs;
    let p = 0;
    if (k > 0) {
      const nominal = Math.min(last, Math.round(k * Ha));
      const nat = Math.min(nd - L, Math.floor((prev + Hs) / D)); // where the previous grain naturally continues
      const lo = Math.max(0, Math.ceil((nominal - tol) / D));
      const hi = Math.min(Math.floor(last / D), nd - L, Math.floor((nominal + tol) / D));
      p = nominal;
      if (nat >= 0 && hi >= lo) {
        let bestScore = -Infinity;
        for (let q = lo; q <= hi; q++) {
          let dot = 0;
          let en = 0;
          for (let i = 0; i < L; i++) {
            const x = mono[q + i];
            dot += x * mono[nat + i];
            en += x * x;
          }
          const score = dot / Math.sqrt(en + 1e-9);
          if (score > bestScore) {
            bestScore = score;
            p = q * D;
          }
        }
      }
      p = Math.max(0, Math.min(last, p));
    }
    for (let c = 0; c < input.length; c++) {
      const src = input[c];
      const dst = out[c];
      for (let i = 0; i < N; i++) dst[s + i] += win[i] * src[p + i];
    }
    for (let i = 0; i < N; i++) norm[s + i] += win[i];
    prev = p;
  }
  return out.map((o) => {
    const r = new Float32Array(nOut);
    for (let i = 0; i < nOut; i++) r[i] = norm[i] > 1e-3 ? o[i] / norm[i] : o[i];
    return r;
  });
}

/** Plain linear resampling to n samples (only for tiny bits of sound). */
function resample(ch: Float32Array, n: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(n);
  const k = ch.length > 1 ? (ch.length - 1) / Math.max(1, n - 1) : 0;
  for (let i = 0; i < n; i++) {
    const x = i * k;
    const j = Math.floor(x);
    const f = x - j;
    out[i] = (ch[j] ?? 0) * (1 - f) + (ch[Math.min(ch.length - 1, j + 1)] ?? 0) * f;
  }
  return out;
}

/** An AudioBuffer played `rate` times as fast with the same pitch (a new buffer, made with `make`). */
export function stretchBuffer(buf: AudioBuffer, rate: number, make: (channels: number, length: number, sampleRate: number) => AudioBuffer): AudioBuffer {
  const chans = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
  const out = stretchChannels(chans, buf.sampleRate, rate);
  const res = make(buf.numberOfChannels, out[0].length, buf.sampleRate);
  out.forEach((d, c) => res.copyToChannel(d, c));
  return res;
}
