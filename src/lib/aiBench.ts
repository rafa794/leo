/**
 * Measuring hook for the native AI work (docs/agents/native-engine.md, phase 1a): `await window.__orionAiBench()` in
 * the Android app over CDP runs Quitar fondo (MODNet, ISNet if downloaded), Borrar (MI-GAN, LaMa — also Expandir's
 * model) and Ampliar (×4) on the same synthetic picture and returns times plus small result thumbnails to compare.
 * The engine is chosen by localStorage `orion.aiEp` (web = WebAssembly as before, nnapi16 / nnapi / xnnpack / cpu);
 * reload the page between engines (workers keep their sessions).
 */
import { autoMask } from './cutout';
import { eraseOnCanvas } from './objectRemoval';
import { upscaleCanvas } from './aiUpscale';
import { hasModel } from './modelCache';
import { CUTOUT_MODELS, LAMA_URL } from './aiModels';
import { fetchGpuModel, gpuModelMb, gpuModelReady, nativeAiLog } from './nativeAi';
import type { InterpReply, InterpRequest } from '../ai/interp.worker';
import { RIFE_URL } from './smoothSlow';

/** Cámara lenta fluida: one invented frame (t = 0.5) between a picture and the same one moved 24 px, w × h */
async function rife(w: number, h: number) {
  const portrait = h > w;
  const id = portrait ? 'rife_p' : 'rife_l';
  if (gpuModelMb(id)) await fetchGpuModel(id).catch(() => false);
  const wk = new Worker(new URL('../ai/interp.worker.ts', import.meta.url), { type: 'module' });
  let n = 0;
  const ask = (m: Omit<InterpRequest, 'id' | 'url' | 'threads'>, tr: Transferable[] = []) =>
    new Promise<InterpReply>((resolve) => {
      const id = ++n;
      wk.onmessage = (e: MessageEvent<InterpReply>) => e.data.id === id && !('progress' in e.data) && resolve(e.data);
      wk.postMessage({ ...m, id, url: RIFE_URL, threads: 1 } as InterpRequest, tr);
    });
  await ask({ warmup: true, portrait });
  const frame = async (dx: number) => {
    const c = picture(w, h);
    const d = document.createElement('canvas');
    d.width = w;
    d.height = h;
    d.getContext('2d')!.drawImage(c, dx, 0);
    return createImageBitmap(d);
  };
  return async () => {
    const a = await frame(0);
    const b = await frame(24);
    const r = await ask({ a, b, ts: [0.5], maxSide: 640 }, [a, b]);
    if (!('ok' in r) || !r.ok || !r.frames) throw new Error('error' in r ? r.error : 'sin fotograma');
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')!.drawImage(r.frames[0], 0, 0);
    return c;
  };
}

function picture(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#7fb4e6');
  sky.addColorStop(1, '#d9c9a0');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#3c6b2f';
  g.fillRect(0, h * 0.7, w, h * 0.3);
  // a "person": head + body
  g.fillStyle = '#c98f6b';
  g.beginPath();
  g.arc(w / 2, h * 0.3, h * 0.09, 0, 7);
  g.fill();
  g.fillStyle = '#b0302c';
  g.fillRect(w / 2 - h * 0.12, h * 0.39, h * 0.24, h * 0.45);
  for (let i = 0; i < 400; i++) {
    g.fillStyle = `hsl(${(i * 37) % 360} 40% ${30 + (i % 40)}%)`;
    g.fillRect((i * 97) % w, h * 0.7 + ((i * 53) % (h * 0.3)), 3, 3);
  }
  return c;
}
const thumb = (c: HTMLCanvasElement) => {
  const t = document.createElement('canvas');
  t.width = 96;
  t.height = Math.round((96 * c.height) / c.width);
  t.getContext('2d')!.drawImage(c, 0, 0, t.width, t.height);
  return t.toDataURL('image/png');
};

/** 12 caption lines, as «Traducir vídeo» sends them */
const LINES = [
  'Hola a todos y bienvenidos a un nuevo vídeo del canal.',
  'Hoy os voy a enseñar cómo preparo mi bolsa antes de un partido.',
  'Lo primero que meto siempre son las botas, porque una vez se me olvidaron.',
  'Después van las espinilleras, la camiseta y una botella de agua bien grande.',
  'Si llueve, me llevo también una chaqueta y unos calcetines de repuesto.',
  'La verdad es que al principio me daba mucha pereza hacerlo la noche anterior.',
  'Pero desde que lo hago así duermo mucho mejor y llego tranquilo.',
  '¿Y vosotros? Contadme en los comentarios qué lleváis siempre encima.',
  'Mi entrenador dice que el partido empieza mucho antes de salir al campo.',
  'Y creo que tiene toda la razón, aunque me costó años entenderlo.',
  'En el próximo vídeo os enseñaré los ejercicios que hago para calentar.',
  'Si os ha gustado, dadle a me gusta y nos vemos el domingo que viene.',
];
export async function runAiBench(only?: string[]) {
  const out: Record<string, { first: number; again: number; thumb?: string; r?: unknown } | string> = {};
  const want = (k: string) => !only || only.includes(k);
  const time = async (k: string, f: () => Promise<HTMLCanvasElement>) => {
    try {
      let t = performance.now();
      await f();
      const first = performance.now() - t;
      t = performance.now();
      const r = await f();
      out[k] = { first: Math.round(first), again: Math.round(performance.now() - t), thumb: thumb(r) };
      // full-size result, to compare engines pixel by pixel over CDP
      ((window as { __aiBenchFull?: Record<string, string> }).__aiBenchFull ??= {})[k] = r.toDataURL('image/png');
    } catch (e) {
      out[k] = 'error: ' + String(e).slice(0, 200);
    }
  };
  if (want('modnet')) await time('modnet', () => autoMask(picture(1024, 768), 'modnet'));
  if (want('isnet')) await time('isnet', () => autoMask(picture(1024, 768), 'isnet'));
  const erase = (q: 'fast' | 'high') => async () => {
    const c = picture(1024, 768);
    const m = new Uint8Array(c.width * c.height);
    for (let y = 230; y < 650; y++) for (let x = 430; x < 600; x++) m[y * c.width + x] = 1;
    await eraseOnCanvas(c, m, q);
    return c;
  };
  if (want('migan')) await time('migan', erase('fast'));
  if (want('lama') && (only?.includes('lama') || (await gpuModelReady('lama')) || (await hasModel(LAMA_URL)))) await time('lama', erase('high'));
  // words and voice (only by name: they download models): times only
  const times = async (k: string, run: () => Promise<unknown>) => {
    if (!only?.includes(k)) return;
    try {
      const t0 = performance.now();
      await run();
      const t1 = performance.now();
      const r = await run();
      out[k] = { first: Math.round(t1 - t0), again: Math.round(performance.now() - t1), r };
    } catch (e) {
      out[k] = 'error: ' + String(e).slice(0, 200);
    }
  };
  // the whole job of the «Traducir» button, on the open project: __orionAiBench(['hooks']) then __orionTranslate.translateVideo(…)
  if (only?.includes('hooks')) Object.assign(window, { __orionTranslate: await import('./videoTranslate'), __orionTts: await import('./tts') });
  await times('translate', async () => (await import('./videoTranslate')).translateLines(LINES, 'es', 'en', () => {}));
  await times('translate2', async () => (await import('./videoTranslate')).translateLines(LINES, 'es', 'pt', () => {}));
  await times('music', async () => [...(await (await import('./music')).embedText('calm piano for a sunset at the beach')).slice(0, 4)]);
  await times('voice', async () => {
    const { synthesize, VOICES } = await import('./tts');
    const r = await synthesize(LINES[0], VOICES.find((v) => v.lang.startsWith('es'))!, 1, 'bench');
    return r.pcm.length / r.sampleRate;
  });
  if (want('upscale')) await time('upscale', () => upscaleCanvas(picture(512, 384), 4));
  if (want('rife')) await time('rife', await rife(1280, 720));
  if (want('rife_p')) await time('rife_p', await rife(720, 1280));
  return { ep: localStorage.getItem('orion.aiEp') || 'default', results: out, native: nativeAiLog.slice(-40) };
}
