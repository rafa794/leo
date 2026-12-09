/// <reference lib="webworker" />
/**
 * Voice processing with RNNoise (open source, free), running in a worker.
 *  - isolate: keeps the voice and removes background noise
 *  - remove-voice: keeps everything except the voice (original minus the isolated voice)
 *  - enhance («Mejorar voz · Normal»): light RNNoise denoise + the studio chain of `lib/voiceEnhance.ts`
 *  - enhance-pro («Mejorar voz · Potente»): RNNoise + the GTCRN model (`ai/gtcrn.ts`) + the same chain
 * Input must be 48 kHz.
 */
import { Rnnoise } from '@shiguredo/rnnoise-wasm';
import { down3, enhanceChain, highBand, up3 } from '../lib/voiceEnhance';

type Msg = { id: number; channels: Float32Array[]; mode: 'isolate' | 'remove-voice' | 'enhance' | 'enhance-pro'; base?: string };

// RNNoise output lags its input by this many samples (measured)
const RNNOISE_DELAY = 960;

let rnnoise: Promise<Rnnoise> | null = null;

/** Called every few hundred frames with the share of this channel done (0..1). */
type Tick = (done: number) => void;

function denoise(r: Rnnoise, input: Float32Array, tick: Tick): Float32Array {
  const N = r.frameSize; // 480
  const state = r.createDenoiseState();
  const out = new Float32Array(input.length);
  const frame = new Float32Array(N);
  // process with a delay compensation tail
  const total = input.length + RNNOISE_DELAY;
  for (let i = 0, f = 0; i < total; i += N, f++) {
    if (f % 100 === 0) tick(i / total); // every second of audio
    for (let k = 0; k < N; k++) {
      const idx = i + k;
      frame[k] = idx < input.length ? input[idx] * 32768 : 0;
    }
    state.processFrame(frame);
    for (let k = 0; k < N; k++) {
      const o = i + k - RNNOISE_DELAY;
      if (o >= 0 && o < out.length) out[o] = frame[k] / 32768;
    }
  }
  state.destroy();
  return out;
}

// GTCRN session (only loaded for «Potente»)
let gtcrn: Promise<{ ort: typeof import('onnxruntime-web'); s: import('onnxruntime-web').InferenceSession }> | null = null;
function loadGtcrn(base: string) {
  gtcrn ??= (async () => {
    const ort = await import('onnxruntime-web/wasm');
    ort.env.wasm.numThreads = 1;
    const r = await fetch(`${base}models/gtcrn/gtcrn_simple.onnx`);
    if (!r.ok) throw new Error('No se encontró el modelo para mejorar la voz');
    const s = await ort.InferenceSession.create(new Uint8Array(await r.arrayBuffer()), { executionProviders: ['wasm'] });
    return { ort: ort as unknown as typeof import('onnxruntime-web'), s };
  })().catch((err) => {
    gtcrn = null;
    throw err;
  });
  return gtcrn;
}

async function enhance(r: Rnnoise, id: number, channels: Float32Array[], pro: boolean, base: string) {
  const post = (p: number) => self.postMessage({ id, progress: p });
  const n = channels[0].length;
  // 1) light denoise: mostly the RNNoise voice, a touch of the original so it doesn't sound "underwater"
  const dn = pro ? 0.3 : 0.6;
  let voice = channels.map((ch, c) => {
    const v = denoise(r, ch, (d) => post(((c + d) / channels.length) * dn));
    if (!pro) for (let i = 0; i < n; i++) v[i] = v[i] * 0.85 + ch[i] * 0.15;
    return v;
  });
  // 2) «Potente»: the GTCRN model on the 16 kHz mono mix, plus the RNNoise air above 7.5 kHz
  if (pro) {
    const g = await loadGtcrn(base);
    const mono = new Float32Array(n);
    for (const c of channels) for (let i = 0; i < n; i++) mono[i] += c[i] / channels.length;
    const { gtcrnEnhance } = await import('./gtcrn');
    const enh = up3(await gtcrnEnhance(g.ort, g.s, down3(mono), (p) => post(0.3 + p * 0.5)), n);
    voice = voice.map((v) => {
      const hi = highBand(v);
      const o = new Float32Array(n);
      for (let i = 0; i < n; i++) o[i] = enh[i] + hi[i];
      return o;
    });
  }
  // 3) studio chain
  const from = pro ? 0.8 : 0.6;
  return enhanceChain(voice, (p) => post(from + p * (1 - from)));
}

self.onmessage = async (e: MessageEvent<Msg>) => {
  const { id, channels, mode } = e.data;
  try {
    rnnoise ??= Rnnoise.load();
    const r = await rnnoise;
    if (mode === 'enhance' || mode === 'enhance-pro') {
      const out = await enhance(r, id, channels, mode === 'enhance-pro', e.data.base ?? '/');
      return self.postMessage({ id, channels: out }, { transfer: out.map((c) => c.buffer) });
    }
    const result = channels.map((ch, c) => {
      // progress of the whole job, all channels together
      const voice = denoise(r, ch, (done) => self.postMessage({ id, progress: (c + done) / channels.length }));
      if (mode === 'isolate') return voice;
      const rest = new Float32Array(ch.length);
      for (let i = 0; i < ch.length; i++) rest[i] = ch[i] - voice[i];
      return rest;
    });
    self.postMessage({ id, channels: result }, { transfer: result.map((c) => c.buffer) });
  } catch (err) {
    self.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
