/// <reference lib="webworker" />
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input, type EncodedPacket, type InputVideoTrack } from 'mediabunny';

/**
 * The scrub decoder, off the main thread (see scrub.ts).
 *
 * It talks to the phone's / computer's video chip through ONE WebCodecs decoder that stays open for as long as you
 * scrub, fed packet by packet. Measured on a Galaxy S22 with its own 4K HEVC footage:
 *  - a decoder opened per jump (what mediabunny's sinks do) cost 360–465 ms; jumping with the open one ~100–170 ms;
 *  - feeding it directly decodes ~150 frames/s (5× real time), against 15 frames/s through a canvas sink;
 *  - shrinking a frame to preview size on an OffscreenCanvas here takes ~0.6 ms.
 *
 * Strategy (like native mobile editors):
 *  - forward: keep feeding from where we are, a little past the finger, so every frame passing under it is shown;
 *  - when the finger runs ahead of the decoder: feed the key frame just before it (it decodes on its own, so it's on
 *    screen almost at once) and carry on from there;
 *  - backward: start again from the key frame before the target; the frames up to it stay cached on the main thread,
 *    so stepping back frame by frame is instant.
 */

type In =
  | { type: 'open'; id: string; file: File; width: number; smooth?: ImageSmoothingQuality }
  | { type: 'target'; id: string; t: number; have: boolean }
  | { type: 'close'; id: string }
  | { type: 'stats'; id: string };

export type ScrubOut =
  | { type: 'info'; id: string; frameDur: number; failed: boolean }
  | { type: 'frame'; id: string; t: number; bitmap: ImageBitmap }
  | { type: 'stats'; id: string; stats: Record<string, number | string> };

const AHEAD = 0.4; // seconds fed past the finger (pushes the target frame out of the decoder, and the drag goes on)
const QUEUE = 4; // packets waiting inside the decoder at most: a jump never waits behind a long queue

class Source {
  private track: InputVideoTrack | null = null;
  private packets: EncodedPacketSink | null = null;
  private config: VideoDecoderConfig | null = null;
  private decoder: VideoDecoder | null = null;
  private canvas: OffscreenCanvas | null = null;
  private ctx: OffscreenCanvasRenderingContext2D | null = null;
  private rotation = 0;
  private ready: Promise<void>;
  private frameDur = 1 / 30;

  private target = 0;
  private have = false;
  private running = false;
  private closed = false;
  private wake: (() => void) | null = null;

  // feeding state (one "generation" per restart)
  private gen = 0;
  private genOf = new Map<number, number>(); // chunk timestamp (µs) → generation it was fed in
  private next: EncodedPacket | null = null; // next packet to feed (decode order)
  private fedPts = -Infinity; // latest timestamp fed in this generation
  private startKey = Infinity; // key frame this generation started at (Infinity: must restart)
  private outPts = -Infinity; // latest frame out of the decoder in this generation
  private sentInGen = false;
  private lastSent = 0;
  private lastOutput = 0;
  private lastFed = 0;
  /** counters, for measuring on a device (message 'stats') */
  stats: Record<string, number | string> = { fed: 0, keysFed: 0, out: 0, sent: 0, restarts: 0, decoderErrors: 0, opens: 0, flushes: 0 };

  constructor(
    readonly id: string,
    file: File,
    width: number,
    private smooth: ImageSmoothingQuality = 'low',
  ) {
    this.ready = (async () => {
      let failed = false;
      try {
        if (typeof VideoDecoder === 'undefined') throw new Error('no WebCodecs');
        const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
        const track = await input.getPrimaryVideoTrack();
        if (!track) throw new Error('no video');
        const base = (await track.getDecoderConfig()) as VideoDecoderConfig | null;
        if (!base) throw new Error('no config');
        let config: VideoDecoderConfig = { ...base, hardwareAcceleration: 'prefer-hardware', optimizeForLatency: true };
        if (!(await VideoDecoder.isConfigSupported(config).catch(() => null))?.supported) {
          config = { ...base, optimizeForLatency: true };
          if (!(await VideoDecoder.isConfigSupported(config).catch(() => null))?.supported) throw new Error('no decode');
        }
        this.track = track;
        this.config = config;
        this.packets = new EncodedPacketSink(track);
        this.rotation = track.rotation;
        const w = Math.min(width, track.displayWidth);
        const h = Math.max(2, Math.round((w * track.displayHeight) / track.displayWidth / 2) * 2);
        this.canvas = new OffscreenCanvas(w, h);
        this.ctx = this.canvas.getContext('2d', { alpha: false });
        // computers: the good filter when shrinking (4K → preview size without jagged edges); phones keep the fast one
        if (this.ctx) this.ctx.imageSmoothingQuality = this.smooth;
        const stats = await track.computePacketStats(60).catch(() => null);
        if (stats?.averagePacketRate) this.frameDur = 1 / stats.averagePacketRate;
        this.openDecoder();
      } catch {
        failed = true;
      }
      post({ type: 'info', id: this.id, frameDur: this.frameDur, failed });
    })();
  }

  private openDecoder() {
    try {
      this.decoder?.close();
    } catch {
      /* already closed */
    }
    this.decoder = new VideoDecoder({
      output: (f) => this.onOutput(f),
      // a broken stream (or a key frame it didn't like): open a new decoder, start again from a key frame
      error: (e) => {
        this.stats.decoderErrors = +this.stats.decoderErrors + 1;
        this.stats.lastError = String(e?.message ?? e).slice(0, 160);
        this.decoder = null;
        this.startKey = Infinity;
        this.next = null;
        this.poke();
      },
    });
    this.decoder.configure(this.config!);
    this.stats.opens = +this.stats.opens + 1;
    this.genOf.clear();
    this.startKey = Infinity; // a fresh decoder must start on a key frame
    this.next = null;
  }

  setTarget(t: number, have: boolean) {
    this.target = t;
    this.have = have;
    if (this.running) this.poke();
    else void this.run();
  }

  private poke() {
    const w = this.wake;
    this.wake = null;
    w?.();
  }

  private sleep(ms: number) {
    return new Promise<void>((res) => {
      const done = () => {
        clearTimeout(timer);
        if (this.wake === done) this.wake = null;
        res();
      };
      const timer = setTimeout(done, ms);
      this.wake = done;
    });
  }

  private onOutput(frame: VideoFrame) {
    const ts = frame.timestamp / 1e6;
    this.stats.out = +this.stats.out + 1;
    const gen = this.genOf.get(frame.timestamp);
    this.genOf.delete(frame.timestamp);
    const current = gen === this.gen;
    if (current) this.outPts = Math.max(this.outPts, ts);
    this.lastOutput = performance.now();
    const tt = this.target;
    // Send what the finger is near; the first frame after a jump (the key frame: instant feedback); and, far
    // from the finger, ~25 a second, so the main thread isn't flooded with frames nobody would see.
    const near = ts >= tt - 0.3 && ts <= tt + AHEAD + this.frameDur;
    if (near || (current && !this.sentInGen) || performance.now() - this.lastSent > 40) {
      if (current) this.sentInGen = true;
      this.send(frame, ts);
    }
    frame.close();
    if (ts <= tt + 1e-4 && tt - ts < this.frameDur * 1.5) this.have = true;
    this.poke();
  }

  private send(frame: VideoFrame, t: number) {
    const c = this.canvas!;
    const ctx = this.ctx!;
    const { width: w, height: h } = c;
    if (this.rotation) {
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.rotate((this.rotation * Math.PI) / 180);
      const sideways = this.rotation % 180 !== 0;
      const dw = sideways ? h : w;
      const dh = sideways ? w : h;
      ctx.drawImage(frame, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    } else ctx.drawImage(frame, 0, 0, w, h);
    const bitmap = c.transferToImageBitmap();
    this.stats.sent = +this.stats.sent + 1;
    this.lastSent = performance.now();
    post({ type: 'frame', id: this.id, t, bitmap }, [bitmap]);
  }

  private keyMemo = { t: NaN, p: null as EncodedPacket | null };
  private async keyBefore(t: number) {
    if (this.keyMemo.t === t) return this.keyMemo.p;
    const p = (await this.packets!.getKeyPacket(t).catch(() => null)) ?? (await this.packets!.getFirstPacket().catch(() => null));
    this.keyMemo = { t, p };
    return p;
  }

  private restartAt(k: EncodedPacket) {
    this.stats.restarts = +this.stats.restarts + 1;
    this.gen++;
    this.next = k;
    this.startKey = k.timestamp;
    this.fedPts = -Infinity;
    this.outPts = -Infinity;
    this.sentInGen = false;
  }

  /** Decode just this key frame and push it out now (the decoder then needs a key frame again). */
  private async keyOnly(dec: VideoDecoder, key: EncodedPacket) {
    this.stats.keyJumps = +(this.stats.keyJumps ?? 0) + 1;
    this.gen++;
    this.sentInGen = false;
    const chunk = key.toEncodedVideoChunk();
    this.genOf.set(chunk.timestamp, this.gen);
    try {
      dec.decode(chunk);
      await dec.flush();
    } catch {
      this.openDecoder();
    }
    this.fedPts = key.timestamp;
    this.outPts = key.timestamp;
    this.startKey = Infinity; // flushed: carrying on frame by frame starts again from a key frame
    this.next = null;
  }

  private async run() {
    this.running = true;
    try {
      await this.ready;
      if (!this.config) return;
      let restarts = 0;
      let lastTarget = NaN;
      for (;;) {
        if (this.closed) return;
        if (!this.decoder || this.decoder.state === 'closed') this.openDecoder();
        const dec = this.decoder!;
        const t = this.target;
        if (t !== lastTarget) {
          lastTarget = t;
          restarts = 0;
        }

        if (!this.have) {
          let key: EncodedPacket | null = null;
          // The finger ran ahead of the decoder into another key-frame block: show that key frame alone, pushed out
          // at once (~0.1–0.2 s on a phone), instead of decoding every frame in between. Very fast drags become a
          // quick series of key frames, like native editors; when the finger slows down, the next round goes on
          // frame by frame from there.
          if (t - this.fedPts > this.frameDur * 4) {
            key = await this.keyBefore(t);
            if (this.closed) return;
            if (this.target !== t) continue; // moved while looking it up
            if (key && key.timestamp > this.fedPts + 1e-4) {
              if (++restarts > 6) break;
              await this.keyOnly(dec, key);
              continue;
            }
          }
          // Start again from the key frame before the target: it's before where we started (or the decoder was
          // flushed), the decoder already passed it (going back), or there's nothing left to feed.
          if (t < this.startKey - 1e-4 || (this.outPts > t + 1e-4 && t < this.fedPts) || (!this.next && this.fedPts < t)) {
            key ??= await this.keyBefore(t);
            if (this.closed) return;
            if (this.target !== t) continue;
            if (!key || ++restarts > 6) break; // can't get closer (e.g. a broken file)
            this.restartAt(key);
          }
        }

        // feed: up to a little past the finger, without a long queue
        const limit = t + AHEAD;
        if (this.next && this.fedPts < limit && dec.decodeQueueSize < QUEUE) {
          const p = this.next;
          const chunk = p.toEncodedVideoChunk();
          this.genOf.set(chunk.timestamp, this.gen);
          try {
            dec.decode(chunk);
          } catch {
            this.openDecoder();
            continue;
          }
          this.stats.fed = +this.stats.fed + 1;
          if (p.type === 'key') this.stats.keysFed = +this.stats.keysFed + 1;
          this.fedPts = Math.max(this.fedPts, p.timestamp);
          this.lastFed = performance.now();
          this.next = await this.packets!.getNextPacket(p).catch(() => null);
          continue;
        }

        if (this.have && (this.fedPts >= limit || !this.next)) break; // shown, and a bit ahead is on its way: rest

        // End of the file, or the decoder sitting on the last frames: push them out. (After a flush the decoder
        // must start again on a key frame.)
        const stuck = dec.decodeQueueSize === 0 && performance.now() - Math.max(this.lastOutput, this.lastFed) > 120 && this.fedPts > -Infinity;
        if (!this.have && stuck && (!this.next || this.fedPts >= limit)) {
          this.stats.flushes = +this.stats.flushes + 1;
          await dec.flush().catch(() => {});
          this.startKey = Infinity;
          this.next = null;
          this.fedPts = -Infinity;
          if (!this.have && ++restarts > 3) break;
          continue;
        }
        await this.sleep(30);
      }
    } catch {
      /* a broken file: the player falls back to the <video> */
    } finally {
      this.running = false;
    }
  }

  close() {
    this.closed = true;
    this.poke();
    try {
      this.decoder?.close();
    } catch {
      /* already closed */
    }
    this.decoder = null;
  }
}

const sources = new Map<string, Source>();
const post = (m: ScrubOut, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer);

self.onmessage = (e: MessageEvent<In>) => {
  const m = e.data;
  if (m.type === 'open') {
    sources.get(m.id)?.close();
    sources.set(m.id, new Source(m.id, m.file, m.width, m.smooth));
  } else if (m.type === 'target') {
    sources.get(m.id)?.setTarget(m.t, m.have);
  } else if (m.type === 'stats') {
    const s = sources.get(m.id);
    if (s) post({ type: 'stats', id: m.id, stats: s.stats });
  } else if (m.type === 'close') {
    sources.get(m.id)?.close();
    sources.delete(m.id);
  }
};
