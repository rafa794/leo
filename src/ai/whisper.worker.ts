/// <reference lib="webworker" />
/**
 * Speech-to-text with OpenAI Whisper (open source) running locally via transformers.js.
 * The model is downloaded once from Hugging Face and cached by the browser. 100% free.
 */
import { pipeline, env, WhisperTextStreamer } from '@huggingface/transformers';

env.allowLocalModels = false;

type Msg = { type: 'transcribe'; audio: Float32Array; model: string; language: string | null };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let asr: any = null;
let loadedModel = '';
let engine = '';

async function load(model: string) {
  if (asr && loadedModel === model) return asr;
  const progress_callback = (p: { status: string; file?: string; progress?: number; loaded?: number; total?: number }) => {
    if (p.status === 'progress' && p.file?.endsWith('.onnx')) {
      self.postMessage({ type: 'progress', stage: 'download', file: p.file, progress: p.progress ?? 0 });
    }
  };
  const hasWebGPU = 'gpu' in navigator && !!(await (navigator as unknown as { gpu: { requestAdapter: () => Promise<unknown> } }).gpu.requestAdapter().catch(() => null));
  try {
    if (!hasWebGPU) throw new Error('no webgpu');
    asr = await pipeline('automatic-speech-recognition', model, {
      device: 'webgpu',
      dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
      progress_callback,
    });
    engine = 'webgpu';
  } catch {
    asr = await pipeline('automatic-speech-recognition', model, { device: 'wasm', dtype: 'q8', progress_callback });
    engine = 'wasm';
  }
  loadedModel = model;
  return asr;
}

self.onmessage = async (e: MessageEvent<Msg>) => {
  const { audio, model, language } = e.data;
  try {
    self.postMessage({ type: 'progress', stage: 'load', progress: 0 });
    const t = await load(model);
    self.postMessage({ type: 'progress', stage: 'transcribe', progress: 0, engine });
    // real progress: the pipeline goes through 30 s windows that move 20 s at a time; the streamer tells us each
    // window's end and the time stamp Whisper has reached inside it
    const SR = 16000, WIN = 30 * SR, JUMP = 20 * SR;
    const windows = audio.length <= WIN ? 1 : 1 + Math.ceil((audio.length - WIN) / JUMP);
    let done = 0, at = 0, last = 0;
    const report = () => {
      const len = Math.min(WIN, audio.length - done * JUMP) / SR;
      const p = ((done + Math.min(1, at / Math.max(1, len))) / windows) * 100;
      if (p - last >= 1 || p >= 100) self.postMessage({ type: 'progress', stage: 'transcribe', progress: (last = Math.min(100, p)) });
    };
    const streamer = new WhisperTextStreamer(t.tokenizer, {
      skip_prompt: true,
      callback_function: () => {},
      on_chunk_start: (x: number) => ((at = x), report()),
      on_chunk_end: (x: number) => ((at = x), report()),
      on_finalize: () => ((done = Math.min(windows, done + 1)), (at = 0), report()),
    });
    const out = await t(audio, {
      streamer,
      return_timestamps: true,
      chunk_length_s: 30,
      stride_length_s: 5,
      task: 'transcribe', // never translate to English (it did when no language was given)
      ...(language ? { language } : {}),
    });
    self.postMessage({ type: 'done', chunks: out.chunks ?? [{ text: out.text, timestamp: [0, audio.length / 16000] }] });
  } catch (err) {
    self.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
