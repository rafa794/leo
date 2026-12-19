/// <reference lib="webworker" />
/**
 * "Buscar con IA" in the music library: turns the typed words (already put in English) into a CLAP text embedding,
 * the same space as the tracks' audio embeddings made by scripts/music-analyze.mjs (LAION larger_clap_music_and_speech,
 * Apache-2.0). The text half (~125 MB, q8) is downloaded once from Hugging Face (pinned revision) and cached.
 */
import { AutoTokenizer, ClapTextModelWithProjection, env } from '@huggingface/transformers';
import { hasGpu } from './gpu';
import { nativeSessionFrom } from './ortSession';

env.allowLocalModels = false;
const MODEL = 'Xenova/larger_clap_music_and_speech';
const REV = 'e9fd5ac1dbf3280936a7fc3ec8a020453ff184db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let ready: Promise<[any, any]> | null = null;
let current = 0;

self.onmessage = async (e: MessageEvent<{ id: number; text: string }>) => {
  const { id, text } = e.data;
  current = id;
  try {
    ready ??= Promise.all([
      AutoTokenizer.from_pretrained(MODEL, { revision: REV }),
      (async () => {
        // Android: the model runs natively and is downloaded there
        const n = await nativeSessionFrom(`https://huggingface.co/${MODEL}/resolve/${REV}/onnx/text_model_quantized.onnx`, 'clap-text', 'buscar música', (p) => self.postMessage({ id: current, type: 'progress', progress: p }));
        if (n) return (feeds: Record<string, { type: string; data: BigInt64Array; dims: number[] }>) => {
          const f: Record<string, InstanceType<typeof n.Tensor>> = {};
          for (const k of n.inputNames) f[k] = new n.Tensor('int64', feeds[k].data, feeds[k].dims);
          return n.run(f);
        };
        const opts = (device: 'webgpu' | 'wasm') => ({
          revision: REV,
          dtype: 'q8' as const,
          device,
          progress_callback: (p: { status: string; file?: string; progress?: number }) => {
            if (p.status === 'progress' && p.file?.endsWith('.onnx')) self.postMessage({ id: current, type: 'progress', progress: (p.progress ?? 0) / 100 });
          },
        });
        // the GPU when there is one, the CPU otherwise
        try {
          if (!(await hasGpu())) throw new Error('no webgpu');
          return await ClapTextModelWithProjection.from_pretrained(MODEL, opts('webgpu'));
        } catch {
          return ClapTextModelWithProjection.from_pretrained(MODEL, opts('wasm'));
        }
      })(),
    ]);
    const [tok, model] = await ready;
    const { text_embeds } = await model(tok([text], { padding: true, truncation: true }));
    const v = Float32Array.from(text_embeds.data as Float32Array);
    const n = Math.hypot(...v) || 1;
    for (let i = 0; i < v.length; i++) v[i] /= n;
    self.postMessage({ id, type: 'done', embed: v });
  } catch (err) {
    ready = null;
    self.postMessage({ id, type: 'error', error: err instanceof Error ? err.message : String(err) });
  }
};
