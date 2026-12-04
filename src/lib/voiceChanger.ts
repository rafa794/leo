import { stretchBuffer } from './timeStretch';

/**
 * «Efectos de voz» (like phone editors' voice changer), plain Web Audio + WSOLA, no AI: rendered offline on the
 * CPU (a minute of audio in well under a second), so preview (ai/voice.ts cache) and export sound the same.
 * Pitch shifts = the sound played faster / slower (resampled) and then stretched back to its length with the
 * pitch-keeping time-stretch Leo already uses for speed changes.
 */
export const VOICE_CHANGERS = ['robot', 'chipmunk', 'deep', 'monster', 'echo', 'cave', 'radio', 'phone'] as const;
export type VoiceChanger = (typeof VOICE_CHANGERS)[number];
export const isVoiceChanger = (fx: string): fx is VoiceChanger => (VOICE_CHANGERS as readonly string[]).includes(fx);

const make = (ch: number, len: number, sr: number) => new AudioBuffer({ numberOfChannels: ch, length: Math.max(1, len), sampleRate: sr });

/** Same length, pitch × `k` (k > 1 higher). */
async function pitch(buf: AudioBuffer, k: number): Promise<AudioBuffer> {
  // resample so it plays k times as fast (higher and shorter)…
  const ctx = new OfflineAudioContext(buf.numberOfChannels, Math.max(1, Math.round(buf.length / k)), buf.sampleRate);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.playbackRate.value = k;
  src.connect(ctx.destination);
  src.start();
  const fast = await ctx.startRendering();
  // …then back to the original length with the same (new) pitch
  return stretchBuffer(fast, fast.length / buf.length, make);
}

/** A small room / cave reverb made by code (decaying noise). */
function impulse(ctx: BaseAudioContext, seconds: number, decay: number) {
  const len = Math.round(ctx.sampleRate * seconds);
  const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return ir;
}

/** A soft clipper curve (radio / monster grit). */
function curve(amount: number) {
  const n = 1024;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = ((1 + amount) * x) / (1 + amount * Math.abs(x));
  }
  return c;
}

export async function applyVoiceChanger(input: AudioBuffer, fx: VoiceChanger): Promise<AudioBuffer> {
  let buf = input;
  if (fx === 'chipmunk') buf = await pitch(buf, 1.6);
  if (fx === 'deep') buf = await pitch(buf, 0.75);
  if (fx === 'monster') buf = await pitch(buf, 0.6);
  const tail = fx === 'echo' ? 1.2 : fx === 'cave' ? 2.5 : 0;
  const ctx = new OfflineAudioContext(buf.numberOfChannels, buf.length + Math.round(tail * buf.sampleRate), buf.sampleRate);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  let last: AudioNode = src;
  const chain = (n: AudioNode) => {
    last.connect(n);
    last = n;
    return n;
  };
  const out = ctx.createGain();
  out.connect(ctx.destination);
  switch (fx) {
    case 'robot': {
      // ring modulation: the voice times a low tone, plus a short metallic comb
      const ring = ctx.createGain();
      ring.gain.value = 0;
      const osc = ctx.createOscillator();
      osc.frequency.value = 55;
      osc.connect(ring.gain);
      osc.start();
      chain(ring);
      const comb = ctx.createDelay();
      comb.delayTime.value = 0.008;
      const fb = ctx.createGain();
      fb.gain.value = 0.45;
      last.connect(comb);
      comb.connect(fb);
      fb.connect(comb);
      comb.connect(out);
      last.connect(out);
      out.gain.value = 1.4;
      break;
    }
    case 'monster': {
      const ws = ctx.createWaveShaper();
      ws.curve = curve(3);
      chain(ws);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 3500;
      chain(lp).connect(out);
      out.gain.value = 0.9;
      break;
    }
    case 'echo': {
      last.connect(out);
      const d = ctx.createDelay(1);
      d.delayTime.value = 0.28;
      const fb = ctx.createGain();
      fb.gain.value = 0.42;
      last.connect(d);
      d.connect(fb);
      fb.connect(d);
      d.connect(out);
      break;
    }
    case 'cave': {
      const dry = ctx.createGain();
      dry.gain.value = 0.7;
      last.connect(dry);
      dry.connect(out);
      const conv = ctx.createConvolver();
      conv.buffer = impulse(ctx, 2.4, 2.2);
      const wet = ctx.createGain();
      wet.gain.value = 0.55;
      last.connect(conv);
      conv.connect(wet);
      wet.connect(out);
      break;
    }
    case 'radio':
    case 'phone': {
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = fx === 'phone' ? 400 : 250;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = fx === 'phone' ? 3200 : 4500;
      chain(hp);
      chain(lp);
      const ws = ctx.createWaveShaper();
      ws.curve = curve(fx === 'phone' ? 6 : 2.5);
      chain(ws).connect(out);
      out.gain.value = fx === 'phone' ? 0.8 : 1;
      break;
    }
    default:
      last.connect(out); // the pitch-only ones (chipmunk, deep)
  }
  src.start();
  const r = await ctx.startRendering();
  if (!tail) return r;
  // keep the original length (the echo / reverb tail beyond the clip is cut)
  const cut = make(r.numberOfChannels, input.length, r.sampleRate);
  for (let c = 0; c < r.numberOfChannels; c++) cut.copyToChannel(r.getChannelData(c).subarray(0, input.length), c);
  return cut;
}
