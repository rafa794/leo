/// <reference lib="webworker" />
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from 'mediabunny';

/**
 * Filmstrip thumbnails of a video, made off the main thread (media.ts asks for one at a time, between drags).
 * Each one is the key frame nearest the asked time: a single frame to decode. On a Galaxy S22 making them on the main
 * thread cost ~1 s of drawImage / frame copies in the first seconds after importing a 21-min video, right when people
 * start dragging the playhead.
 */
export type ThumbIn = { type: 'open'; file: File; tw: number; th: number } | { type: 'thumb'; t: number } | { type: 'close' };
export type ThumbOut = { type: 'ready' } | { type: 'thumb'; url: string | null } | { type: 'failed' };

const post = (m: ThumbOut) => (self as unknown as Worker).postMessage(m);

let sink: EncodedPacketSink | null = null;
let decoder: VideoDecoder | null = null;
let canvas: OffscreenCanvas | null = null;
let rotation = 0;
let got: VideoFrame | null = null;

async function open(file: File, tw: number, th: number) {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  const track = await input.getPrimaryVideoTrack();
  if (!track || !(await track.canDecode())) throw new Error('no decode');
  const config = (await track.getDecoderConfig()) as VideoDecoderConfig;
  sink = new EncodedPacketSink(track);
  rotation = track.rotation;
  // (display sizes already have the rotation in them: swapping them again squashed phone videos into a wide picture)
  const w = track.displayWidth;
  const h = track.displayHeight;
  // big enough to COVER a timeline tile in device pixels (portrait videos are cropped, so they need more height)
  const k = Math.min(1, Math.max(tw / w, th / h));
  canvas = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  decoder = new VideoDecoder({ output: (f) => (got?.close(), (got = f)), error: () => {} });
  decoder.configure(config);
}

async function thumb(t: number): Promise<string | null> {
  if (!sink || !decoder || !canvas) return null;
  const p = await sink.getKeyPacket(t, { verifyKeyPackets: false });
  if (!p) return null;
  decoder.decode(p.toEncodedVideoChunk());
  await decoder.flush();
  const f = got;
  got = null;
  if (!f) return null;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  const { width: cw, height: ch } = canvas;
  if (rotation) {
    ctx.save();
    ctx.translate(cw / 2, ch / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    const side = rotation % 180 !== 0;
    ctx.drawImage(f, -(side ? ch : cw) / 2, -(side ? cw : ch) / 2, side ? ch : cw, side ? cw : ch);
    ctx.restore();
  } else ctx.drawImage(f, 0, 0, cw, ch);
  f.close();
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
  return new FileReaderSync().readAsDataURL(blob);
}

self.onmessage = async (e: MessageEvent<ThumbIn>) => {
  const m = e.data;
  try {
    if (m.type === 'open') {
      await open(m.file, m.tw, m.th);
      post({ type: 'ready' });
    } else if (m.type === 'thumb') post({ type: 'thumb', url: await thumb(m.t) });
    else if (m.type === 'close') {
      decoder?.close();
      self.close();
    }
  } catch {
    post({ type: 'failed' });
  }
};
