import { Capacitor } from '@capacitor/core';

/** Running as the Android app (Capacitor). */
export const isNative = Capacitor.isNativePlatform();

const blobToBase64 = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(',') + 1));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });

interface SavedFile {
  /** where the user can find it */
  where: string;
  /** native file uri (Android), used to share it */
  uri?: string;
}

/**
 * Saves a file for the user: a normal download in the browser / Mac app,
 * or a file on Android: videos and pictures in DCIM/Leo (the gallery's «Leo» album; Android only takes those two
 * there), anything else in Documentos/Leo (written in pieces so big videos fit in memory).
 */
export async function saveFile(blob: Blob, name: string): Promise<SavedFile> {
  if (!isNative) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    return { where: 'Descargas' };
  }
  const { Filesystem, Directory } = await import('@capacitor/filesystem');
  const write = async (directory: (typeof Directory)[keyof typeof Directory], path: string) => {
    const t0 = performance.now();
    try {
      return await writeChunks(directory, path);
    } finally {
      console.info(`[LeoPhoto] saved ${Math.round(blob.size / 1024)} KB in ${Math.round(performance.now() - t0)} ms`);
    }
  };
  const writeChunks = async (directory: (typeof Directory)[keyof typeof Directory], path: string) => {
    const CHUNK = 3 * 1024 * 1024; // multiple of 3 → base64 pieces join cleanly
    for (let off = 0; off < Math.max(1, blob.size); off += CHUNK) {
      const data = await blobToBase64(blob.slice(off, off + CHUNK));
      if (off === 0) await Filesystem.writeFile({ path, data, directory, recursive: true });
      else await Filesystem.appendFile({ path, data, directory });
    }
    return (await Filesystem.getUri({ path, directory })).uri;
  };
  try {
    if (/\.(mp4|mov|webm|mkv|jpe?g|png|webp|gif|heic|avif)$/i.test(name))
      return { where: 'la galería (DCIM/Leo)', uri: await write(Directory.ExternalStorage, `DCIM/Leo/${name}`) };
    return { where: 'Documentos/Leo', uri: await write(Directory.Documents, `Leo/${name}`) };
  } catch {
    // some phones don't let apps write there: keep it in the app and offer "Compartir"
    const uri = await write(Directory.Data, `exports/${name}`);
    return { where: 'la app (usa Compartir para guardarlo)', uri };
  }
}

/** Android share sheet: TikTok, Instagram, YouTube, WhatsApp, Drive, Fotos… */
export async function shareFile(uri: string, title: string) {
  const { Share } = await import('@capacitor/share');
  await Share.share({ title, files: [uri], dialogTitle: 'Compartir' });
}

/** Audio types by extension: a native download has no response headers to read it from. */
const AUDIO_TYPES: Record<string, string> = { mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac' };
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';

async function urlKey(url: string) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(url)));
  return Array.from(d.slice(0, 10), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Downloads a file from a music / sound library. In the browser it goes through the local server
 * (some sites don't allow direct downloads from a web page). The Android app downloads it natively straight into
 * its cache folder (real progress; before, the whole file crossed the bridge as base64 and was decoded byte by byte
 * on the main thread) and keeps it there, so the same track in another project is back at once.
 */
export async function fetchLibraryFile(url: string, onProgress?: (p: number) => void): Promise<Blob> {
  if (isNative) {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    const ext = (new URL(url).pathname.match(/\.(\w{2,4})$/)?.[1] ?? 'mp3').toLowerCase();
    const path = `leo-music/${await urlKey(url)}.${ext}`;
    const have = await Filesystem.stat({ path, directory: Directory.Cache }).then((s) => s.size > 0).catch(() => false);
    if (!have) {
      // into a .part file first: a download cut halfway must not look like a finished one next time
      const part = `${path}.part`;
      // downloadFile doesn't create the folder, `recursive` or not ("Error downloading file")
      await Filesystem.mkdir({ path: 'leo-music', directory: Directory.Cache, recursive: true }).catch(() => {});
      const h = await Filesystem.addListener('progress', (e) => {
        if (e.url === url && e.contentLength > 0) onProgress?.(Math.min(1, e.bytes / e.contentLength));
      });
      try {
        await Filesystem.downloadFile({ url, path: part, directory: Directory.Cache, recursive: true, progress: true, headers: { 'user-agent': UA } });
        await Filesystem.rename({ from: part, to: path, directory: Directory.Cache });
      } catch (e) {
        await Filesystem.deleteFile({ path: part, directory: Directory.Cache }).catch(() => {});
        throw e instanceof Error ? e : new Error('No se pudo descargar');
      } finally {
        h.remove();
      }
    }
    const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache });
    const r = await fetch(Capacitor.convertFileSrc(uri));
    const blob = r.ok ? await r.blob() : null;
    // an error page saved as the song (the native download keeps whatever the server sent)
    const head = blob ? new Uint8Array(await blob.slice(0, 1).arrayBuffer())[0] : 0;
    if (!blob || blob.size < 1024 || head === 0x3c /* '<' */) {
      await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => {});
      throw new Error('No se pudo descargar');
    }
    onProgress?.(1);
    return new Blob([blob], { type: AUDIO_TYPES[ext] ?? 'audio/mpeg' });
  }
  const hit = recent.get(url);
  if (hit) {
    onProgress?.(1);
    return hit;
  }
  const res = await fetch(`${import.meta.env.BASE_URL}__download?url=${encodeURIComponent(url)}`);
  if (!res.ok || !res.body) throw new Error('No se pudo descargar');
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (total) onProgress?.(got / total);
  }
  const blob = new Blob(chunks as BlobPart[], { type: res.headers.get('content-type') ?? 'audio/mpeg' });
  recent.set(url, blob);
  if (recent.size > 3) recent.delete(recent.keys().next().value!);
  return blob;
}
/** Browser / computer: the last few library files, so listening (its waveform) and then adding downloads once. */
const recent = new Map<string, Blob>();
