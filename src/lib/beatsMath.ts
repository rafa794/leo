/**
 * «Ritmo» (beat marks): finds the beats of a song from its samples — an onset curve (rises in loudness, 10 ms hops),
 * the tempo by autocorrelation (70–180 BPM), the grid's phase that lands on the most onsets, then each beat nudged
 * to the nearest real onset. Pure maths: unit-tested. Times in seconds from the start of the samples.
 */
export function detectBeatsFromSamples(samples: Float32Array, sampleRate: number): { beats: number[]; bpm: number } {
  const hop = Math.max(1, Math.round(sampleRate * 0.01));
  const n = Math.floor(samples.length / hop);
  if (n < 200) return { beats: [], bpm: 0 };
  // energy per hop (log), then its positive change = onset strength
  const e = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) s += samples[j] * samples[j];
    e[i] = Math.log(1e-9 + s / hop);
  }
  const on = new Float32Array(n);
  for (let i = 1; i < n; i++) on[i] = Math.max(0, e[i] - e[i - 1]);
  // remove the slow average (keeps the hits)
  const W = 30;
  const flat = new Float32Array(n);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc += on[i];
    if (i >= W) acc -= on[i - W];
    flat[i] = Math.max(0, on[i] - acc / Math.min(i + 1, W));
  }
  // tempo: autocorrelation over lags of 0.33…0.86 s (180…70 BPM), a soft preference for ~120 BPM
  let bestLag = 50;
  let bestScore = -Infinity;
  for (let lag = 33; lag <= 86; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += flat[i] * flat[i - lag];
    const bpm = 6000 / lag;
    s *= Math.exp(-Math.pow(Math.log2(bpm / 120), 2) * 0.5);
    if (s > bestScore) {
      bestScore = s;
      bestLag = lag;
    }
  }
  // phase: the offset of the grid that collects the most onset strength
  let bestPhase = 0;
  let bestSum = -Infinity;
  for (let ph = 0; ph < bestLag; ph++) {
    let s = 0;
    for (let i = ph; i < n; i += bestLag) s += flat[i];
    if (s > bestSum) {
      bestSum = s;
      bestPhase = ph;
    }
  }
  // the grid, each beat moved to the strongest onset within ±4 hops
  const beats: number[] = [];
  for (let i = bestPhase; i < n; i += bestLag) {
    let k = i;
    for (let j = Math.max(0, i - 4); j <= Math.min(n - 1, i + 4); j++) if (flat[j] > flat[k]) k = j;
    beats.push((k * hop) / sampleRate);
  }
  return { beats, bpm: Math.round(6000 / bestLag) };
}
