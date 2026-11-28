import { create } from 'zustand';
import { EncodedPacketSink } from 'mediabunny';
import { useEditor } from '../store/editor';
import { openInput } from './media';

/**
 * How much this device can take, measured on itself (Configuración → Calidad de la vista previa → Automática).
 *
 * The first time a video of a given size class is in the project, Leo decodes ~2 s of it with the video chip and
 * notes how many frames a second it manages, plus the memory the browser reports. Kept on this device only
 * (localStorage), never sent anywhere. The preview, the scrub frames and the scrub cache are sized from it:
 *  - high:   the phone's full screen resolution (a Galaxy S22 decodes its own 4K HEVC at ~150 frames/s);
 *  - medium: twice the preview's size on screen (what every phone got before);
 *  - low:    a bit less, for modest phones, so a drag still shows ~30 pictures a second.
 * Computers always use full resolution.
 */

export type Tier = 'high' | 'medium' | 'low';
type SizeClass = 'hd' | 'qhd' | 'uhd'; // ≤1080p, ≤1440p, bigger

interface Measure {
  fps: number;
  at: number;
}

const KEY = 'orion.deviceTier';
const load = (): Partial<Record<SizeClass, Measure>> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    return {};
  }
};

const memoryGB = () => (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 0; // rounded, 8 at most

function tierOf(m: Partial<Record<SizeClass, Measure>>): Tier | null {
  // the hardest videos measured so far decide (a 4K project needs more than a 1080p one)
  const r = m.uhd ?? m.qhd ?? m.hd;
  if (!r) return null;
  const mem = memoryGB();
  if (r.fps >= 90 && (!mem || mem >= 6)) return 'high';
  if (r.fps >= 40 && (!mem || mem >= 3)) return 'medium';
  return 'low';
}

export const useDeviceTier = create<{ tier: Tier | null; measures: Partial<Record<SizeClass, Measure>> }>(() => {
  const measures = load();
  return { tier: tierOf(measures), measures };
});
export const deviceTier = () => useDeviceTier.getState().tier;

const sizeClass = (w: number, h: number): SizeClass => (Math.max(w, h) * Math.min(w, h) > 2560 * 1440 ? 'uhd' : Math.max(w, h) * Math.min(w, h) > 1920 * 1080 ? 'qhd' : 'hd');

/** Decode ~2 s of this video as fast as the chip can (frames handed back at once): frames per second. */
async function measureFile(file: File): Promise<number> {
  const track = await openInput(file).getPrimaryVideoTrack();
  if (!track) throw new Error('no video');
  const cfg = (await track.getDecoderConfig()) as VideoDecoderConfig | null;
  if (!cfg) throw new Error('no config');
  const packets = new EncodedPacketSink(track);
  let out = 0;
  const dec = new VideoDecoder({ output: (f) => (out++, f.close()), error: () => {} });
  dec.configure({ ...cfg, hardwareAcceleration: 'prefer-hardware' });
  try {
    // from the first key frame after 1 s (skips any slow start of the file)
    let p = (await packets.getKeyPacket(Math.min(1, (await track.computeDuration()) / 2))) ?? (await packets.getFirstPacket());
    const t0 = performance.now();
    for (let i = 0; i < 60 && p; i++) {
      while (dec.decodeQueueSize > 6) await new Promise((r) => setTimeout(r, 1));
      dec.decode(p.toEncodedVideoChunk());
      p = await packets.getNextPacket(p);
    }
    await Promise.race([dec.flush(), new Promise((r) => setTimeout(r, 8000))]);
    const secs = (performance.now() - t0) / 1000;
    return out / Math.max(0.05, secs);
  } finally {
    try {
      dec.close();
    } catch {
      /* closed */
    }
  }
}

const running = new Map<SizeClass, Promise<void>>();

/** Measures this device with this video if its size class wasn't measured yet. Resolves when there's a tier. */
export function ensureMeasured(file: File, width: number, height: number): Promise<void> {
  const cls = sizeClass(width, height);
  if (useDeviceTier.getState().measures[cls]) return Promise.resolve();
  let p = running.get(cls);
  if (!p) {
    p = (async () => {
      // not while you play or drag (the chip is busy with that, and the number would come out low)
      for (let i = 0; i < 60; i++) {
        const s = useEditor.getState();
        if (!s.playing && !scrubbingNow) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      const fps = await measureFile(file).catch(() => 0);
      if (!fps) return;
      const measures = { ...useDeviceTier.getState().measures, [cls]: { fps: Math.round(fps), at: Date.now() } };
      try {
        localStorage.setItem(KEY, JSON.stringify(measures));
      } catch {
        /* this session only */
      }
      useDeviceTier.setState({ measures, tier: tierOf(measures) });
    })();
    running.set(cls, p);
  }
  return p;
}

let scrubbingNow = false;
export const setTierScrubbing = (on: boolean) => (scrubbingNow = on);
