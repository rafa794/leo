/// <reference lib="webworker" />
/**
 * On-device translation with Opus-MT (Helsinki-NLP, CC-BY-4.0) via transformers.js. Models are downloaded once from
 * Hugging Face at a pinned revision and cached. CPU (wasm, q8): no graphics card needed.
 */
import { pipeline, env, Tensor } from '@huggingface/transformers';
import { hasGpu } from './gpu';

env.allowLocalModels = false;

type Msg = { model: string; revision: string; prefix: string; lines: string[] };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loaded = new Map<string, any>();

self.onmessage = async (e: MessageEvent<Msg>) => {
  const { model, revision, prefix, lines } = e.data;
  try {
    let t = loaded.get(model);
    if (!t) {
      self.postMessage({ type: 'progress', stage: 'download', progress: 0 });
      const opts = (device: 'webgpu' | 'wasm') => ({
        revision,
        dtype: 'q8' as const, // the same files on both: no second download
        device,
        progress_callback: (p: { status: string; file?: string; progress?: number }) => {
          if (p.status === 'progress' && p.file?.endsWith('.onnx')) self.postMessage({ type: 'progress', stage: 'download', progress: p.progress ?? 0 });
        },
      });
      // the GPU when there is one, the CPU otherwise (or if the GPU can't load it)
      try {
        if (!(await hasGpu())) throw new Error('no webgpu');
        t = await pipeline('translation', model, opts('webgpu'));
        console.info('Leo: traductor en la gráfica (WebGPU)');
      } catch {
        t = await pipeline('translation', model, opts('wasm'));
        console.info('Leo: traductor en el procesador');
      }
      loaded.clear(); // keep only one model in memory (phones)
      loaded.set(model, t);
    }
    const out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i].trim();
      if (!text) out.push('');
      else {
        if (!prefix) {
          const r = await t(text, { max_new_tokens: 256 });
          out.push(String((Array.isArray(r) ? r[0] : r).translation_text ?? '').trim());
        } else {
          // transformers.js' Marian tokenizer doesn't turn ">>pt_br<<" into its token (it ends up translated as text),
          // so the target-language token id goes in front by hand
          const ids: number[] = [t.tokenizer.get_vocab().get(prefix.trim()), ...t.tokenizer.encode(text)];
          const input_ids = new Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]);
          const attention_mask = new Tensor('int64', BigInt64Array.from(ids.map(() => 1n)), [1, ids.length]);
          const gen = await t.model.generate({ input_ids, attention_mask, max_new_tokens: 256 });
          out.push(String(t.tokenizer.batch_decode(gen, { skip_special_tokens: true })[0] ?? '').trim());
        }
      }
      self.postMessage({ type: 'progress', stage: 'translate', progress: ((i + 1) / lines.length) * 100 });
    }
    self.postMessage({ type: 'done', lines: out });
  } catch (err) {
    self.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
