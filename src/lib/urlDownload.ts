import { ALL_FORMATS, BlobSource, BufferTarget, EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output } from 'mediabunny';
import { beginTask, endTask, updateTask } from './busy';
import { importFiles } from './importFiles';
import { isNative } from './platform';
import { androidYt } from './yt/android';

/**
 * «Descargar desde URL» (desktop app only): yt-dlp runs in Electron's main process (`electron/ytdlp.cjs`). Sites
 * often keep the best qualities as separate video-only and audio-only streams: both are downloaded and joined here
 * into one MP4 with mediabunny (a remux: no re-encoding, no quality loss, no ffmpeg needed).
 */

export interface YtFormat {
  id: string;
  ext: string;
  vcodec: string;
  acodec: string;
  height: number;
  width: number;
  fps: number;
  size: number;
  tbr: number;
  abr: number;
  note: string;
  protocol: string;
}
export interface YtInfo {
  title: string;
  duration: number;
  thumbnail: string;
  site: string;
  formats: YtFormat[];
}
export interface YtBridge {
  info(url: string): Promise<YtInfo>;
  download(o: { job: string; url: string; format: string }): Promise<{ id: string; name: string; size: number }>;
  cancel(job: string): Promise<void>;
  release(id: string): Promise<void>;
  update(): Promise<string>;
  onProgress(cb: (job: string, p: number) => void): () => void;
  /** the downloaded file (desktop: served at app://orion/__ytfile) */
  read?(id: string): Promise<Blob>;
}

/** desktop app: yt-dlp in Electron; Android: yt-dlp in Pyodide (downloaded the first time); web: none (CORS). */
export const ytBridge = (): YtBridge | null => (window as unknown as { orionApp?: { yt?: YtBridge } }).orionApp?.yt ?? (isNative ? androidYt : null);

/** One choice in the list: a video quality (one stream with sound, or video + audio joined) or the audio alone. */
export interface DownloadOption {
  key: string;
  label: string;
  detail: string;
  height: number;
  audioOnly: boolean;
  /** format ids to download: [combined] or [video, audio] or [audio] */
  formats: string[];
  size: number;
}

/** '' = the site didn't say (still a stream), 'none' = no such stream */
const has = (c: string) => c !== 'none';
const watermarked = (f: YtFormat) => /watermark/i.test(f.note);
/** Leo decodes H.264 best everywhere; VP9 next; AV1 last (slow without hardware decoding). */
const codecRank = (v: string) => (/^(avc|h264)/.test(v) ? 3 : /^(vp0?9)/.test(v) || !v ? 2 : /^(av01|av1)/.test(v) ? 1 : 0);
const audioRank = (f: YtFormat) => (/^mp4a|aac/.test(f.acodec) ? 2 : /opus/.test(f.acodec) ? 1 : 0);

/** The audio stream used next to video-only streams and for «Solo audio»: AAC (m4a) first, then the best bitrate. */
export function bestAudio(formats: YtFormat[]): YtFormat | null {
  const a = formats.filter((f) => has(f.acodec) && !has(f.vcodec) && !watermarked(f) && !f.height);
  a.sort((x, y) => audioRank(y) - audioRank(x) || (y.abr || y.tbr) - (x.abr || x.tbr));
  return a[0] ?? null;
}

/**
 * Every video quality the site offers (one entry per height, best fps first) plus «Solo audio». Watermarked
 * variants (TikTok marks them) are left out whenever another stream exists.
 */
export function downloadOptions(info: YtInfo): DownloadOption[] {
  const fs = info.formats.some((f) => !watermarked(f)) ? info.formats.filter((f) => !watermarked(f)) : info.formats;
  const audio = bestAudio(fs);
  const byHeight = new Map<string, { f: YtFormat; score: number; combined: boolean }>();
  for (const f of fs) {
    if (!has(f.vcodec) || codecRank(f.vcodec) === 0) continue;
    const combined = has(f.acodec);
    // no audio stream at all (a silent post): the video alone
    const silent = !combined && !audio;
    const fps = Math.round(f.fps || 30) > 30 ? 60 : 30;
    const key = `${f.height}-${fps}`;
    // prefer a codec Leo plays easily, then one stream with sound, then bitrate
    const score = codecRank(f.vcodec) * 1e7 + (combined ? 5e6 : 0) + (f.tbr || 0);
    const cur = byHeight.get(key);
    if (!cur || score > cur.score) byHeight.set(key, { f, score, combined: combined || silent });
  }
  const out: DownloadOption[] = [...byHeight.entries()]
    .map(([key, { f, combined }]) => {
      const fps = Math.round(f.fps || 30) > 30 ? Math.round(f.fps) : 0;
      const size = (f.size || 0) + (combined ? 0 : audio?.size || 0);
      const codec = codecRank(f.vcodec) === 3 ? 'H.264' : !f.vcodec ? 'MP4' : codecRank(f.vcodec) === 2 ? 'VP9' : 'AV1';
      return {
        key,
        label: f.height ? `${f.height}p${fps ? ` ${fps}` : ''}` : 'Original',
        detail: f.height ? `${f.width}×${f.height} · ${codec}` : 'La calidad que da la web',
        height: f.height,
        audioOnly: false,
        formats: combined ? [f.id] : [f.id, audio!.id],
        size,
      };
    })
    .sort((a, b) => b.height - a.height || b.label.localeCompare(a.label));
  if (audio)
    out.push({
      key: 'audio',
      label: 'Solo audio',
      detail: `${/^mp4a|aac/.test(audio.acodec) ? 'M4A' : audio.ext.toUpperCase()}${audio.abr ? ` · ${Math.round(audio.abr)} kbps` : ''}`,
      height: 0,
      audioOnly: true,
      formats: [audio.id],
      size: audio.size,
    });
  return out;
}

/** Default pick: the highest quality that isn't bigger than the project (short side), else the smallest one. */
export function defaultOption(opts: DownloadOption[], projectShortSide: number): DownloadOption | undefined {
  const video = opts.filter((o) => !o.audioOnly);
  return video.find((o) => o.height <= projectShortSide) ?? video[video.length - 1] ?? opts[0];
}

async function fetchFile(id: string): Promise<Blob> {
  const r = await fetch(`app://orion/__ytfile?id=${encodeURIComponent(id)}`);
  if (!r.ok) throw new Error('No se pudo leer la descarga');
  return r.blob();
}

/** Join a video-only and an audio-only file into one MP4 (packets copied as they are). */
export async function joinStreams(video: Blob, audio: Blob): Promise<Blob> {
  const vi = new Input({ source: new BlobSource(video), formats: ALL_FORMATS });
  const ai = new Input({ source: new BlobSource(audio), formats: ALL_FORMATS });
  const vt = await vi.getPrimaryVideoTrack();
  const at = await ai.getPrimaryAudioTrack();
  if (!vt || !at || !vt.codec || !at.codec) throw new Error('Formato de vídeo no compatible');
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const vs = new EncodedVideoPacketSource(vt.codec);
  const as = new EncodedAudioPacketSource(at.codec);
  output.addVideoTrack(vs, { rotation: vt.rotation });
  output.addAudioTrack(as);
  await output.start();
  const vcfg = (await vt.getDecoderConfig()) ?? undefined;
  const acfg = (await at.getDecoderConfig()) ?? undefined;
  const copy = async (sink: EncodedPacketSink, add: (p: Parameters<typeof vs.add>[0], first: boolean) => Promise<void>) => {
    let first = true;
    for await (const p of sink.packets()) {
      await add(p, first);
      first = false;
    }
  };
  await Promise.all([
    copy(new EncodedPacketSink(vt), (p, first) => vs.add(p, first && vcfg ? { decoderConfig: vcfg } : undefined)),
    copy(new EncodedPacketSink(at), (p, first) => as.add(p, first && acfg ? { decoderConfig: acfg } : undefined)),
  ]);
  await output.finalize();
  return new Blob([(output.target as BufferTarget).buffer!], { type: 'video/mp4' });
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'descarga';

/**
 * Download the option in the background (top-bar «En marcha» pill: real %, Cancelar) and add it to Multimedia.
 * Resolves when the file is imported; rejects with 'cancelled' if the user cancels.
 */
export async function downloadToLibrary(url: string, info: YtInfo, opt: DownloadOption): Promise<void> {
  const yt = ytBridge();
  if (!yt) throw new Error('Solo en la app de escritorio');
  const task = `yt-${Date.now()}`;
  const jobs = opt.formats.map((_, i) => `${task}-${i}`);
  const done = jobs.map(() => 0);
  // video ~90 % of the bytes when there are two parts; the join is quick
  const weights = opt.formats.length === 2 ? [0.88, 0.1] : [0.98];
  let cancelled = false;
  const label = `Descargando «${safeName(info.title).slice(0, 40)}»`;
  beginTask(task, label, () => {
    cancelled = true;
    jobs.forEach((j) => yt.cancel(j));
  }, true);
  const off = yt.onProgress((job, p) => {
    const i = jobs.indexOf(job);
    if (i < 0) return;
    done[i] = Math.max(done[i], p);
    updateTask(task, { progress: done.reduce((s, d, k) => s + d * weights[k], 0) });
  });
  const ids: string[] = [];
  try {
    const parts = await Promise.all(opt.formats.map((format, i) => yt.download({ job: jobs[i], url, format }).then((r) => (ids.push(r.id), r))));
    const blobs = await Promise.all(parts.map((p) => (yt.read ? yt.read(p.id) : fetchFile(p.id))));
    let blob: Blob;
    let ext: string;
    if (parts.length === 2) {
      updateTask(task, { label: 'Uniendo vídeo y audio', progress: 0.98 });
      blob = await joinStreams(blobs[0], blobs[1]);
      ext = 'mp4';
    } else {
      blob = blobs[0];
      ext = parts[0].name.split('.').pop() || (opt.audioOnly ? 'm4a' : 'mp4');
    }
    const name = `${safeName(info.title)}${opt.audioOnly ? '' : ` ${opt.label.split(' ')[0]}`}.${ext}`;
    await importFiles([new File([blob], name, { type: blob.type || (opt.audioOnly ? 'audio/mp4' : 'video/mp4') })]);
  } catch (e) {
    throw cancelled ? new Error('cancelled') : e;
  } finally {
    off();
    endTask(task);
    ids.forEach((id) => yt.release(id));
  }
}

/** Short human size: «85 MB». */
export const fmtSize = (b: number) => (!b ? '' : b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
