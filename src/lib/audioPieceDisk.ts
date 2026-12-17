/**
 * Android: decoded audio pieces (see decodeAudioRange in media.ts) kept on disk in the app's cache, so the sound mix
 * of a project opened again doesn't decode every clip's audio from scratch (8-12 s on the S22 for a few minutes of
 * video). 16-bit interleaved PCM, one file per 10 s piece, named after the source file (name hash + size),
 * the piece, its sample rate and channels. Oldest files go past ~600 MB. Elsewhere (desktop / web) nothing is stored.
 */
import { Capacitor } from '@capacitor/core';

function toB64(buf: ArrayBuffer) {
  const u = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

const ON = Capacitor.getPlatform() === 'android';
const PREFIX = 'leo-ap-';
const BUDGET = 600e6;
let fsMod: Promise<typeof import('@capacitor/filesystem')> | null = null;
const fs = () => (fsMod ??= import('@capacitor/filesystem'));
/** the cache dir's piece files (name → size, mtime), read once per session */
let index: Promise<Map<string, { size: number; mtime: number }>> | null = null;

function loadIndex() {
  return (index ??= fs()
    .then(({ Filesystem, Directory }) => Filesystem.readdir({ path: '', directory: Directory.Cache }))
    .then((r) => new Map(r.files.filter((f) => f.name.startsWith(PREFIX)).map((f) => [f.name, { size: f.size, mtime: f.mtime }])))
    .catch(() => new Map()));
}

function fileKey(file: File) {
  // (name + size: a File rebuilt from the project's storage gets a new lastModified every session)
  const name = file.name ?? '';
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = ((h * 33) ^ name.charCodeAt(i)) >>> 0;
  return `${h.toString(36)}_${file.size}`;
}

/** The piece from disk, or undefined when it isn't there (or this isn't Android). */
export async function diskPiece(file: File, i: number): Promise<AudioBuffer | undefined> {
  if (!ON) return undefined;
  try {
    const idx = await loadIndex();
    const pre = `${PREFIX}${fileKey(file)}-${i}-`;
    const name = [...idx.keys()].find((n) => n.startsWith(pre));
    if (!name) return undefined;
    const [sr, ch] = name.slice(pre.length, -4).split('-').map(Number);
    const { Filesystem, Directory } = await fs();
    const { uri } = await Filesystem.getUri({ path: name, directory: Directory.Cache });
    const pcm = new Int16Array(await (await fetch(Capacitor.convertFileSrc(uri))).arrayBuffer());
    const len = Math.floor(pcm.length / ch);
    if (!len || !sr || !ch) return undefined;
    const out = new AudioBuffer({ length: len, numberOfChannels: ch, sampleRate: sr });
    for (let c = 0; c < ch; c++) {
      const d = out.getChannelData(c);
      for (let k = 0; k < len; k++) d[k] = pcm[k * ch + c] / 0x7fff;
    }
    return out;
  } catch {
    return undefined;
  }
}

/** Keeps a decoded piece on disk (in the background; failures only mean it is decoded again next time). */
export async function saveDiskPiece(file: File, i: number, b: AudioBuffer) {
  if (!ON) return;
  try {
    const ch = b.numberOfChannels, len = b.length;
    const pcm = new Int16Array(len * ch);
    for (let c = 0; c < ch; c++) {
      const d = b.getChannelData(c);
      for (let k = 0; k < len; k++) pcm[k * ch + c] = Math.max(-1, Math.min(1, d[k])) * 0x7fff;
    }
    const name = `${PREFIX}${fileKey(file)}-${i}-${b.sampleRate}-${ch}.pcm`;
    const { Filesystem, Directory } = await fs();
    await Filesystem.writeFile({ path: name, data: toB64(pcm.buffer), directory: Directory.Cache });
    const idx = await loadIndex();
    idx.set(name, { size: pcm.byteLength, mtime: Date.now() });
    // over the budget: the oldest pieces go
    let total = 0;
    for (const v of idx.values()) total += v.size;
    if (total <= BUDGET) return;
    for (const [n, v] of [...idx].sort((a, b2) => a[1].mtime - b2[1].mtime)) {
      if (total <= BUDGET * 0.8) break;
      idx.delete(n);
      total -= v.size;
      void Filesystem.deleteFile({ path: n, directory: Directory.Cache }).catch(() => {});
    }
  } catch {
    /* (disk full, no permission…: decoded again next time) */
  }
}




