import { CapacitorHttp } from '@capacitor/core';
import type { YtBridge, YtFormat, YtInfo } from '../urlDownload';
import glue from './leo_ytdlp.py?raw';

/**
 * «Descargar desde URL» on Android: yt-dlp (pure Python) runs inside Pyodide, both downloaded the first time it's used
 * (~15 MB from jsDelivr + PyPI, then kept by the WebView's cache). yt-dlp only finds the streams; the files are
 * downloaded natively (Filesystem.downloadFile: no CORS, no 2 GB memory limit, real progress).
 * Needs JSPI (WebAssembly stack switching, Android System WebView 137+).
 */
const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';

type Py = { runPythonAsync(code: string): Promise<unknown>; runPython(code: string): unknown; loadPackage(p: string): Promise<void>; globals: { get(n: string): (...a: unknown[]) => unknown } };
let py: Promise<Py> | null = null;

const b64ToBytes = (b: string) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));

/** HTTP for yt-dlp through the app's native client (the WebView's fetch would hit CORS). */
async function leoFetch(url: string, method: string, headersJson: string, body?: { toJs?: () => Uint8Array } | Uint8Array) {
  const data = body ? (body instanceof Uint8Array ? body : body.toJs?.()) : undefined;
  const headers = JSON.parse(headersJson) as Record<string, string>;
  const text = data ? new TextDecoder().decode(data) : undefined;
  const json = /json/i.test(Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '');
  const r = await CapacitorHttp.request({
    url,
    method,
    headers,
    // the native side serialises JSON bodies itself: a string would be sent quoted
    data: text !== undefined && json ? JSON.parse(text) : text,
    responseType: 'arraybuffer',
    connectTimeout: 20000,
    readTimeout: 30000,
  });
  // binary/text answers come as base64; JSON answers come already parsed (whatever responseType says)
  const raw =
    typeof r.data === 'string' ? b64ToBytes(r.data) : r.data != null ? new TextEncoder().encode(JSON.stringify(r.data)) : new Uint8Array();
  return { status: r.status, url: r.url || url, headers: JSON.stringify(r.headers ?? {}), body: raw };
}

/**
 * Runs yt-dlp-ejs's challenge script (YouTube's n / sig) in a throw-away worker and returns what it prints. Its own
 * thread and scope: the page is never touched and a hang can't freeze the editor.
 */
function leoRunJs(code: string): Promise<string> {
  const src = `onmessage = (e) => { const out = []; console.log = (x) => out.push(String(x)); try { (0, eval)(e.data); postMessage({ out: out.join('\\n') }); } catch (err) { postMessage({ err: String(err) }); } };`;
  const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  const w = new Worker(url);
  let t = 0;
  return new Promise<string>((resolve, reject) => {
    t = window.setTimeout(() => reject(new Error('El reto de YouTube tardó demasiado')), 60000);
    w.onmessage = (e: MessageEvent<{ out?: string; err?: string }>) => (e.data.err ? reject(new Error(e.data.err)) : resolve(e.data.out ?? ''));
    w.onerror = (e) => reject(new Error(e.message));
    w.postMessage(code);
  }).finally(() => {
    clearTimeout(t);
    w.terminate();
    URL.revokeObjectURL(url);
  });
}

function load(): Promise<Py> {
  py ??= (async () => {
    if (!('Suspending' in WebAssembly)) throw new Error('Actualiza «Android System WebView» en Google Play para usar esta opción');
    Object.assign(globalThis, { leoFetch, leoRunJs });
    const mod = (await import(/* @vite-ignore */ `${PYODIDE}pyodide.mjs`)) as { loadPyodide(o: { indexURL: string }): Promise<Py> };
    const p = await mod.loadPyodide({ indexURL: PYODIDE });
    await p.loadPackage('micropip');
    // the newest yt-dlp every session (sites change often)
    await p.runPythonAsync("import micropip\nawait micropip.install(['yt-dlp', 'yt-dlp-ejs'])");
    p.runPython(glue);
    return p;
  })().catch((e) => {
    py = null;
    throw e;
  });
  return py;
}

type Full = { url?: string; http_headers?: Record<string, string>; protocol?: string; ext?: string; size?: number; chunk?: number };
const cache = new Map<string, Map<string, Full>>(); // page url → format id → direct url + headers
const files = new Map<string, string[]>(); // file id → its part files in the cache folder
const jobs = new Map<string, boolean>(); // job id → cancelled
const listeners = new Set<(job: string, p: number) => void>();

export const androidYt: YtBridge = {
  async info(url) {
    const p = await load();
    let raw: string;
    try {
      raw = (await p.runPythonAsync(`leo_info(${JSON.stringify(url)})`)) as string;
    } catch (e) {
      // a Python traceback: keep yt-dlp's own last line («ERROR: [site] id: …»)
      const m = String((e as Error).message ?? e).match(/ERROR:\s*(?:\[[^\]]+\]\s*[^:]+:\s*)?([^\n]+)\s*$/);
      throw new Error(m ? m[1] : 'No se pudo leer ese enlace');
    }
    const j = JSON.parse(raw);
    const byId = new Map<string, Full>();
    const formats: YtFormat[] = [];
    for (const f of j.formats ?? []) {
      // HLS / DASH manifests need ffmpeg-like assembly: only direct files on the phone
      if (!/^https?$/.test(f.protocol ?? '') || f.ext === 'mhtml') continue;
      byId.set(String(f.format_id), {
        url: f.url, http_headers: f.http_headers, protocol: f.protocol, ext: f.ext,
        size: f.filesize ?? undefined, chunk: f.downloader_options?.http_chunk_size ?? undefined,
      });
      formats.push({
        id: String(f.format_id), ext: f.ext ?? '', vcodec: f.vcodec ?? '', acodec: f.acodec ?? '', height: f.height ?? 0, width: f.width ?? 0,
        fps: f.fps ?? 0, size: f.filesize ?? f.filesize_approx ?? 0, tbr: f.tbr ?? 0, abr: f.abr ?? 0, note: f.format_note ?? '', protocol: f.protocol ?? '',
      });
    }
    cache.set(url, byId);
    return { title: j.title ?? '', duration: j.duration ?? 0, thumbnail: j.thumbnail ?? '', site: j.extractor_key ?? '', formats } satisfies YtInfo;
  },
  async download({ job, url, format }) {
    const f = cache.get(url)?.get(format);
    if (!f?.url) throw new Error('Vuelve a buscar el enlace');
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    const stem = `leo-downloads/${Date.now()}-${format.replace(/\W/g, '')}`;
    // downloadFile doesn't create the folder
    await Filesystem.mkdir({ path: 'leo-downloads', directory: Directory.Cache, recursive: true }).catch(() => {});
    jobs.set(job, false);
    // YouTube (yt-dlp marks it with http_chunk_size) slows one long request to a crawl but serves 10 MB ranges at
    // full speed, like yt-dlp does on the computer. Other sites: one request.
    const chunk = f.chunk && f.size ? f.chunk : 0;
    const ranges = chunk ? Array.from({ length: Math.ceil(f.size! / chunk) }, (_, i) => [i * chunk, Math.min(f.size!, (i + 1) * chunk) - 1]) : [null];
    let done = 0;
    let cur = 0;
    const h = await Filesystem.addListener('progress', (e) => {
      if (e.url !== f.url) return;
      cur = e.bytes;
      const total = chunk ? f.size! : e.contentLength;
      if (total > 0) listeners.forEach((l) => l(job, Math.min(1, (done + cur) / total)));
    });
    const parts: string[] = [];
    try {
      for (const [i, r] of ranges.entries()) {
        if (jobs.get(job)) throw new Error('cancelled');
        const path = `${stem}-${i}.${f.ext || 'mp4'}`;
        const headers = { ...(f.http_headers ?? {}), ...(r ? { Range: `bytes=${r[0]}-${r[1]}` } : {}) };
        const res = await Filesystem.downloadFile({ url: f.url, headers, path, directory: Directory.Cache, recursive: true, progress: true });
        parts.push(res.path ?? path);
        done += r ? r[1] - r[0] + 1 : cur;
        cur = 0;
      }
      if (jobs.get(job)) throw new Error('cancelled');
      const id = crypto.randomUUID();
      files.set(id, parts);
      return { id, name: `${stem.split('/').pop()}.${f.ext || 'mp4'}`, size: done };
    } catch (e) {
      for (const p of parts) await Filesystem.deleteFile({ path: p }).catch(() => {});
      throw e;
    } finally {
      jobs.delete(job);
      h.remove();
    }
  },
  async cancel(job) {
    // a running request can't be stopped: the download stops before its next 10 MB part and is thrown away
    if (jobs.has(job)) jobs.set(job, true);
  },
  async release(id) {
    const ps = files.get(id) ?? [];
    files.delete(id);
    const { Filesystem } = await import('@capacitor/filesystem');
    for (const p of ps) await Filesystem.deleteFile({ path: p }).catch(() => {});
  },
  async read(id) {
    const ps = files.get(id);
    if (!ps) throw new Error('No se pudo leer la descarga');
    const { Capacitor } = await import('@capacitor/core');
    // the parts joined into one Blob
    const blobs = await Promise.all(
      ps.map(async (p) => {
        const r = await fetch(Capacitor.convertFileSrc(p));
        if (!r.ok) throw new Error('No se pudo leer la descarga');
        return r.blob();
      }),
    );
    return new Blob(blobs);
  },
  async update() {
    py = null;
    await load();
    return 'última versión';
  },
  onProgress(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
};
