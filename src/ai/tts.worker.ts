/// <reference lib="webworker" />
/**
 * "Texto a voz": Piper voices (VITS, by the Open Home Foundation / rhasspy), run on the CPU with onnxruntime-web.
 * Fast enough for any computer or phone (a sentence in well under a second on a laptop).
 *
 *  1. the text → phonemes → Piper's phoneme ids, with espeak-ng (piper-phonemize compiled to WebAssembly)
 *  2. the ids → sound, with the voice's ONNX model (22 050 Hz, mono)
 *
 * The phonemizer's files and each voice are downloaded once (Hugging Face / jsDelivr, free) and kept in the browser's
 * Cache Storage ("orion-voices-v1"); afterwards everything works offline. Nothing you write leaves the device.
 */
import * as ort from 'onnxruntime-web/wasm';
import { createSession, type OrtSession } from './ortSession';
import { createPiperPhonemize } from './piper/phonemize.js';

const CACHE = 'orion-voices-v1';
const WASM_BASE = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize';
const SHA = {
  wasm: 'b777cd107a91d2bcc6a1ea46f2c26a662a7407394fe84589198aeaa83dd7a9d6',
  data: '29f1025eb23a5b5c192cd14a6efbce4509402ff265405072ee6f7d1a09b78f8c',
};

type Progress = (loaded: number, total: number) => void;

async function sha256(buf: ArrayBuffer) {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A file from the cache, or downloaded (with progress) and kept for next time. */
async function cached(url: string, onProgress?: Progress, sha?: string): Promise<Blob> {
  const cache = await caches.open(CACHE).catch(() => null);
  const hit = await cache?.match(url);
  if (hit) return hit.blob();
  const r = await fetch(url);
  if (!r.ok || !r.body) throw new Error(`No se pudo descargar la voz (${r.status})`);
  const total = Number(r.headers.get('content-length') ?? 0);
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress?.(loaded, total);
  }
  const blob = new Blob(chunks as BlobPart[], { type: r.headers.get('content-type') ?? 'application/octet-stream' });
  if (sha && (await sha256(await blob.arrayBuffer())) !== sha) throw new Error('El archivo descargado no es el esperado');
  await cache?.put(url, new Response(blob, { headers: { 'content-type': blob.type, 'content-length': String(blob.size) } })).catch(() => {});
  return blob;
}

/* ---------- 1. phonemes ---------- */

let phonemizerUrls: Promise<{ wasm: string; data: string }> | null = null;
function phonemizerFiles(onProgress?: Progress) {
  phonemizerUrls ??= (async () => {
    const [wasm, data] = await Promise.all([cached(`${WASM_BASE}.wasm`, undefined, SHA.wasm), cached(`${WASM_BASE}.data`, onProgress, SHA.data)]);
    return { wasm: URL.createObjectURL(wasm), data: URL.createObjectURL(data) };
  })().catch((e) => {
    phonemizerUrls = null;
    throw e;
  });
  return phonemizerUrls;
}

async function phonemeIds(text: string, espeakVoice: string): Promise<number[]> {
  const urls = await phonemizerFiles();
  return new Promise<number[]>((resolve, reject) => {
    let got = false;
    createPiperPhonemize({
      print: (line: string) => {
        try {
          const ids = JSON.parse(line).phoneme_ids as number[];
          got = true;
          resolve(ids);
        } catch {
          /* not the result line */
        }
      },
      printErr: () => {}, // espeak-ng warnings
      locateFile: (u: string) => (u.endsWith('.wasm') ? urls.wasm : u.endsWith('.data') ? urls.data : u),
    })
      .then((m) => {
        m.callMain(['-l', espeakVoice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
        if (!got) reject(new Error('No se pudo leer el texto'));
      })
      .catch(reject);
  });
}

/* ---------- 2. the voice ---------- */

interface VoiceConfig {
  audio: { sample_rate: number };
  espeak: { voice: string };
  inference: { noise_scale: number; length_scale: number; noise_w: number };
  speaker_id_map?: Record<string, number>;
}
const sessions = new Map<string, Promise<{ session: OrtSession; config: VoiceConfig }>>();
function voice(url: string, onProgress?: Progress) {
  let s = sessions.get(url);
  if (!s) {
    s = (async () => {
      ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
      const config = JSON.parse(await (await cached(`${url}.json`)).text()) as VoiceConfig;
      const model = await cached(url, onProgress);
      const session = await createSession(new Uint8Array(await model.arrayBuffer()), {}, 'texto a voz');
      return { session, config };
    })().catch((e) => {
      sessions.delete(url);
      throw e;
    });
    // keep at most two voices in memory
    if (sessions.size >= 2) sessions.delete(sessions.keys().next().value!);
    sessions.set(url, s);
  }
  return s;
}

/** Sentences of a reasonable size (the model works best on short pieces). */
function pieces(text: string): string[] {
  const out: string[] = [];
  for (const para of text.split(/\n+/)) {
    const sentences = para.match(/[^.!?¡¿…]+[.!?…]*|[¡¿][^.!?…]*[.!?…]*/g) ?? [para];
    let cur = '';
    for (const s of sentences) {
      if ((cur + s).length > 300 && cur) {
        out.push(cur.trim());
        cur = '';
      }
      cur += s;
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out.filter((p) => /[\p{L}\p{N}]/u.test(p));
}

/** Several texts at once: starting the phonemizer is nearly all its time. */
async function phonemeIdsMany(texts: string[], espeakVoice: string): Promise<number[][]> {
  if (!texts.length) return [];
  const urls = await phonemizerFiles();
  const got: number[][] = [];
  const m = await createPiperPhonemize({
    print: (line: string) => {
      try {
        got.push(JSON.parse(line).phoneme_ids as number[]);
      } catch {
        /* not a result line */
      }
    },
    printErr: () => {},
    locateFile: (u: string) => (u.endsWith('.wasm') ? urls.wasm : u.endsWith('.data') ? urls.data : u),
  });
  try {
    m.callMain(['-l', espeakVoice, '--input', JSON.stringify(texts.map((text) => ({ text }))), '--espeak_data', '/espeak-ng-data']);
  } catch {
    /* it ends by throwing */
  }
  if (got.length === texts.length && got.every((g) => g?.length)) return got;
  return Promise.all(texts.map((t) => phonemeIds(t, espeakVoice)));
}

/** Android: the texts as numbers and the voice's settings; the sound is made natively (Voice.java) */
async function numbers(id: number, texts: string[], url: string) {
  const progress: Progress = (l, t) => postMessage({ type: 'progress', id, stage: 'download', p: t ? l / t : 0 });
  const [config] = await Promise.all([cached(`${url}.json`).then((b) => b.text()).then((t) => JSON.parse(t) as VoiceConfig), phonemizerFiles(progress)]);
  const cut = texts.map(pieces);
  const ids = await phonemeIdsMany(cut.flat(), config.espeak.voice);
  let at = 0;
  const c = config.inference;
  return { lines: cut.map((p) => ids.slice(at, (at += p.length))), rate: config.audio.sample_rate, scales: [c.noise_scale, c.length_scale, c.noise_w] };
}

async function speak(id: number, text: string, url: string, speaker: number, speed: number) {
  const progress: Progress = (l, t) => postMessage({ type: 'progress', id, stage: 'download', p: t ? l / t : 0 });
  const [{ session, config }] = await Promise.all([voice(url, progress), phonemizerFiles(progress)]);
  const sr = config.audio.sample_rate;
  const gap = new Float32Array(Math.round(sr * 0.18));
  const parts: Float32Array[] = [];
  const list = pieces(text);
  for (let i = 0; i < list.length; i++) {
    postMessage({ type: 'progress', id, stage: 'speak', p: i / list.length });
    const ids = await phonemeIds(list[i], config.espeak.voice);
    const feeds: Record<string, ort.Tensor> = {
      input: new session.Tensor('int64', BigInt64Array.from(ids.map((n) => BigInt(n))), [1, ids.length]),
      input_lengths: new session.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
      scales: new session.Tensor('float32', Float32Array.from([config.inference.noise_scale, config.inference.length_scale / speed, config.inference.noise_w]), [3]),
    };
    if (config.speaker_id_map && Object.keys(config.speaker_id_map).length) feeds.sid = new session.Tensor('int64', BigInt64Array.from([BigInt(speaker)]), [1]);
    const res = await session.run(feeds);
    parts.push(res.output.data as Float32Array, gap);
  }
  const n = parts.reduce((a, p) => a + p.length, 0);
  const pcm = new Float32Array(n);
  let o = 0;
  for (const p of parts) {
    pcm.set(p, o);
    o += p.length;
  }
  return { pcm, sampleRate: sr };
}

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'numbers') {
    return void numbers(m.id, m.texts, m.url).then(
      (r) => postMessage({ type: 'done', id: m.id, ...r }),
      (err) => postMessage({ type: 'error', id: m.id, error: String(err) }),
    );
  }
  if (m.type !== 'speak') return;
  try {
    const { pcm, sampleRate } = await speak(m.id, m.text, m.url, m.speaker ?? 0, m.speed ?? 1);
    postMessage({ type: 'done', id: m.id, pcm, sampleRate }, { transfer: [pcm.buffer] });
  } catch (err) {
    postMessage({ type: 'error', id: m.id, error: err instanceof Error ? err.message : String(err) });
  }
};
