/**
 * Big AI models (LaMa eraser, face landmarks, upscaler, frame interpolation…) are downloaded the first time they are
 * used and kept in Cache Storage `orion-ai-v1`, so they work offline afterwards. Works in windows AND workers (no DOM).
 * Configuración → Espacio counts / deletes this cache.
 *
 * Always pin URLs to a fixed commit / version: the cached copy is keyed by the URL.
 */
export const AI_CACHE = 'orion-ai-v1';

export type Progress = (loaded: number, total: number) => void;

/** Returns the model's bytes: from the cache, or downloaded (with progress) and stored. */
export async function fetchModel(url: string, onProgress?: Progress, signal?: AbortSignal): Promise<Uint8Array> {
  const cache = await globalThis.caches?.open(AI_CACHE).catch(() => null);
  const hit = await cache?.match(url).catch(() => undefined);
  if (hit) {
    const buf = new Uint8Array(await hit.arrayBuffer());
    onProgress?.(buf.length, buf.length);
    return buf;
  }
  const res = await fetch(url, { signal });
  if (!res.ok || !res.body) throw new Error('No se pudo descargar el modelo de IA (¿sin conexión?)');
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress?.(loaded, total || loaded);
  }
  const buf = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.length;
  }
  await cache?.put(url, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } })).catch(() => {});
  return buf;
}

/** True when the model is already on this device (no download needed). */
export async function hasModel(url: string) {
  const cache = await globalThis.caches?.open(AI_CACHE).catch(() => null);
  return !!(await cache?.match(url).catch(() => undefined));
}

/** "12 / 208 MB" */
export const mb = (n: number) => `${Math.round(n / 1048576)} MB`;
