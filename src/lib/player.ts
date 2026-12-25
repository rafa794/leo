import { setForeground } from './foreground';
import { previewUrl } from './proxies';
import { fixedOnViewer } from './photoLayers';
import { useEditor, projectDuration } from '../store/editor';
import { onFontLoaded } from './fonts';
import { onGlTransitions } from './glTransition';
import { animFrame } from './animatedImage';
import { avatarFrame } from './avatars';
import type { Clip, MediaClip, MediaItem, Track } from '../types';
import { colorPass } from './gl';
import { bitmapOffPage } from './bitmapOff';
import { onFxKeptStale, renderFrame, setPreviewPool, setVisibleArea, type FrameSource, type HitBox } from './render';
import { releaseScrub, scrubFrame, shownTime } from './scrub';
import { setScrubbing } from './scrubCache';

const COARSE = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
import { dropStandIn, isPending, standInOf } from './draftPicture';
import { onSegmenterChange } from '../ai/segmenter';
import { onFacesChange } from './faceFx';
import { isFaceFx } from './aiEffects';
import { photoFrameDrawn } from './openCover';
import { onObjectMasks } from './objectMask';
import { assignSlots, flattenLeaves, leafGain, slotOwners, type Leaf } from './timeline';
import { getPreviewFx, onFxReady } from '../ai/voice';
import { stretchBuffer } from './timeStretch';
import { prefs, usePrefs } from '../store/prefs';
import { setNativeCut } from '../ai/segmenter';
import { cutOf, cutWaiting, forgetDrag } from './pausedMatte';
import { nativePreview } from './nativePreview';

/** voice effects native makes itself on Android (VoiceFx.java) */
const AI_FX_PAGE = new Set(['isolate', 'remove-voice', 'enhance', 'enhance-pro']);

/** `offset` / `rate` are in the played buffer's seconds; `k` = its seconds per source second (1, or 1 / speed when
 * the sound was stretched to keep its pitch); `buffer` = the processed sound it was made from. */
type FxVoice = { node: AudioBufferSourceNode; gain: GainNode; startCtx: number; offset: number; rate: number; k: number; buffer: AudioBuffer };

/**
 * Real-time preview. Clips of the same file share a few <video>/<audio> elements (see assignSlots), kept in sync with
 * a master clock, and composites everything onto a canvas every animation frame.
 * Clips with a voice effect play their processed audio through Web Audio instead.
 */
/** open videos at most (each holds a hardware decoder, and phones have few) */
const MAX_VIDEOS = COARSE ? 4 : 8;
/** the next clip starts playing (silently) this long before its cut: no pause at the cut while it gets going */
const LEAD = 0.15;

class PreviewEngine {
  /** Plays the timeline without sound (voice-over: the mic must not pick up the video). */
  silent = false;
  private canvas: HTMLCanvasElement | null = null;
  private elements = new Map<string, HTMLMediaElement>();
  private images = new Map<string, HTMLImageElement>();
  /** photos whose pixels are decoded (img.decode(), off the main thread): drawing one before that decoded a 28 MP
   * photo synchronously on the first frame (~1 s frozen on a Galaxy S22 after Retrato's save) */
  private decoded = new WeakSet<HTMLImageElement>();
  /** a big photo's screen-size copy, decoded and shrunk off the main thread from its file (screenCopy) */
  private copies = new WeakMap<HTMLImageElement, ImageBitmap>();
  /** per clip, the last decoded photo: shown while a replaced picture decodes (no blank frame) */
  private shownImage = new Map<string, HTMLImageElement>();
  private pool = new Map<string, HTMLCanvasElement>();
  private fxVoices = new Map<string, FxVoice>();
  private audioCtx: AudioContext | null = null;
  private raf = 0;
  private clockStart = 0;
  private timeAtStart = 0;
  private dirty = true;
  private leaves: Leaf[] = [];
  private leafByKey = new Map<string, Leaf>();
  /** leaf key → the shared element it plays through (a key of `elements`) */
  private slots = new Map<string, string>();
  /** the leaf each element is playing */
  private playingLeaf = new WeakMap<HTMLMediaElement, string>();
  /** when each element last jumped to its spot while the native picture plays (see sync) */
  private natSeekAt = new WeakMap<HTMLMediaElement, number>();
  /** how far ahead of its spot each element is sent on those jumps (learnt from the drift left after the last) */
  private natLead = new WeakMap<HTMLMediaElement, number>();
  /** since when each element's drift has been over the limit (a short wobble isn't chased) */
  private natOverSince = new WeakMap<HTMLMediaElement, number>();
  /** <audio> elements that had to wait for data while playing (they fell behind by that long) */
  private natStalled = new WeakSet<HTMLMediaElement>();
  /** the speed pull each <audio> has on (±0.015 or 0), see sync */
  private natPull = new WeakMap<HTMLMediaElement, number>();
  /** how far ahead an <audio> is started under the native picture (its start delay), per media file; when each started */
  private startLeads: Record<string, number> = (() => {
    try {
      return JSON.parse(localStorage.getItem('orion.audioStartLeads2') ?? '{}') as Record<string, number>;
    } catch {
      return {};
    }
  })();
  private natStartAt = new WeakMap<HTMLMediaElement, number>();
  /** when each <audio> was last started (its first seconds are pulled in quicker) */
  private natBorn = new WeakMap<HTMLMediaElement, number>();
  /** which learnt delay an <audio> was started with: the file's id (cold start) or `pre:<id>` (waiting, loaded) */
  private natStartKey = new WeakMap<HTMLMediaElement, string>();
  private leadFor(mediaId: string | undefined, fallback = 0.17) {
    const v = mediaId ? this.startLeads[mediaId] : undefined;
    return typeof v === 'number' ? v : fallback;
  }
  private learnLead(mediaId: string | undefined, lead: number) {
    if (!mediaId) return;
    this.startLeads[mediaId] = Math.round(Math.max(0, Math.min(0.25, lead)) * 1000) / 1000;
    const keys = Object.keys(this.startLeads);
    if (keys.length > 200) delete this.startLeads[keys[0]]; // (small: the oldest go)
    try {
      localStorage.setItem('orion.audioStartLeads2', JSON.stringify(this.startLeads));
    } catch {
      /* private mode: learnt again next time */
    }
  }
  /** each sounding piece's last drift (s, + = ahead of the clock): for checking the sync from a debugger */
  readonly lastDrift = new Map<string, number>();
  /** when each of those was last measured (performance.now()) */
  readonly lastDriftAt = new Map<string, number>();
  private elementOf = (leafKey: string) => this.elements.get(this.slots.get(leafKey) ?? '');
  private leavesClips: Clip[] | null = null;
  private leavesTracks: Track[] | null = null;
  /** elements that finished seeking but whose new frame hasn't been drawn yet */
  private undrawn = new Set<HTMLMediaElement>();
  private notReadySince: number | null = null;
  hits: HitBox[] = [];
  /** clip whose mask is being edited on the viewer (its selection frame isn't drawn) */
  maskClip: string | null = null;
  /** size of the selection handles, in canvas pixels (set by the preview from its CSS scale) */
  handlePx = 10;
  /** zoomed view: the part of the canvas on screen (canvas pixels); only that is drawn */
  visible: { x: number; y: number; w: number; h: number } | null = null;
  /** while trimming a clip: show this moment instead of the playhead's (the playhead doesn't move) */
  private showTime: number | null = null;

  /** True while the playhead is being dragged: fast small frames from the scrub decoder. */
  private scrubbing = false;
  private lastFrame = -1;
  /** when the playhead last moved while dragging (a finger resting still lets the <video> get ready meanwhile) */
  private lastMove = 0;
  /** when playback (re)started: the clock waits for the video to be really there, see loop() */
  private playStartedAt = 0;
  private scrubRelease: ReturnType<typeof setTimeout> | null = null;
  /** the last time sent to the native preview while scrubbing */
  private natShown = -1;

  beginScrub() {
    this.scrubbing = true;
    // Android: dragging stays on the web's scrub decoder + cache. Native scrubbing (Media3 1.11's scrubbing mode) was
    // measured on the S22 (17 Dec): 1-9 pictures a second for ~115 positions asked, gaps up to 0.4 s and a player
    // failure on «14 dic 21:30» — far below the web's. Kept to try again: `localStorage['orion.nativeScrub'] = '1'`
    if (nativePreview.ready && localStorage.getItem('orion.nativeScrub') === '1') {
      this.freeWebDecoders();
      nativePreview.activate(false, useEditor.getState().time);
    } else nativePreview.deactivate();
    setScrubbing(true);
    setForeground('scrub', true);
    if (this.scrubRelease) clearTimeout(this.scrubRelease);
  }

  endScrub() {
    this.scrubbing = false;
    nativePreview.deactivate();
    setScrubbing(false);
    setForeground('scrub', false);
    this.scrubAudioEls.forEach((el) => el.pause());
    this.dirty = true;
    // keep the decoded frames a while (you may drag again); then free the memory
    if (this.scrubRelease) clearTimeout(this.scrubRelease);
    this.scrubRelease = setTimeout(() => {
      releaseScrub();
      this.scrubRelease = null;
    }, 20000);
  }

  /* ---- Configuración → "Reproducir el audio al mover el cursor": short bits of sound while dragging the playhead ---- */
  private scrubAudioEls = new Map<string, HTMLAudioElement>();
  private scrubAudioStop: ReturnType<typeof setTimeout> | null = null;
  private lastScrubSound = { t: -1, at: 0 };

  scrubSound(time: number) {
    if (!this.scrubbing || !prefs().scrubAudio) return;
    const now = performance.now();
    if (Math.abs(time - this.lastScrubSound.t) < 1e-3 || now - this.lastScrubSound.at < 80) return;
    this.lastScrubSound = { t: time, at: now };
    const { media } = useEditor.getState();
    const heard = new Set<string>();
    for (const leaf of this.getLeaves()) {
      if (leaf.muted || leaf.hidden || time < leaf.t0 || time >= leaf.t1) continue;
      const m = media.find((x) => x.id === leaf.clip.mediaId);
      if (!m || m.missing || !m.hasAudio || !m.url || heard.has(m.id)) continue;
      heard.add(m.id);
      let el = this.scrubAudioEls.get(m.id);
      if (!el || el.dataset.src !== m.url) {
        el?.pause();
        el = new Audio();
        el.preload = 'auto';
        el.dataset.src = m.url;
        el.src = m.url;
        this.scrubAudioEls.set(m.id, el);
      }
      el.volume = Math.min(1, Math.max(0, leafGain(leaf, time)));
      el.currentTime = leaf.src0 + (time - leaf.t0) * leaf.rate;
      el.play().catch(() => {});
    }
    for (const [id, el] of this.scrubAudioEls) if (!heard.has(id)) el.pause();
    if (this.scrubAudioStop) clearTimeout(this.scrubAudioStop);
    this.scrubAudioStop = setTimeout(() => this.scrubAudioEls.forEach((el) => el.pause()), 140);
  }

  /** Show the frame at time t in the preview without moving the playhead (null = back to the playhead). */
  showAt(t: number | null) {
    this.showTime = t;
    this.dirty = true;
  }

  attach(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.dirty = true;
    if (!this.raf) this.loop();
    this.preloadNative();
  }

  /** Android: the native preview gets the project ready while you look / edit (1 s after the last change, paused),
   *  so pressing play starts it at once instead of loading it then. */
  private preloadTimer: ReturnType<typeof setTimeout> | null = null;
  private preloadUnsub: (() => void) | null = null;
  private preloadNative() {
    if (this.preloadUnsub || !nativePreview.enabled()) return;
    const schedule = () => {
      if (this.preloadTimer) clearTimeout(this.preloadTimer);
      this.preloadTimer = setTimeout(() => {
        this.preloadTimer = null;
        const st = useEditor.getState();
        if (st.playing || this.scrubbing) return schedule();
        void nativePreview.ensure().then((ok) => ok && this.prepSound());
      }, 1000);
    };
    this.preloadUnsub = useEditor.subscribe((st, prev) => {
      if (st.clips !== prev.clips || st.tracks !== prev.tracks || st.settings !== prev.settings || st.media !== prev.media) schedule();
    });
    schedule();
  }

  /** Android, native picture: the sound of the video clips near the playhead as <audio> elements made and buffered
   *  while paused (by file). Made only when play is pressed, they started ~0.3 s late and then waited for data. */
  private readySound = new Map<string, HTMLAudioElement>();
  private prepSound() {
    const st = useEditor.getState();
    if (st.playing || !nativePreview.enabled()) return;
    // (native plays the project's mixed sound itself: nothing to get ready here)
    if (nativePreview.hasSound) {
      for (const el of this.readySound.values()) {
        el.removeAttribute('src');
        el.load();
      }
      this.readySound.clear();
      return;
    }
    const want = new Map<string, number>();
    for (const leaf of this.getLeaves()) {
      if (leaf.clip.type === 'audio' || leaf.muted || leaf.hidden) continue; // (audio clips already are <audio>)
      if (st.time < leaf.t0 - 3 || st.time >= leaf.t1) continue;
      const m = st.media.find((x) => x.id === leaf.clip.mediaId);
      if (!m?.url || m.missing || !m.hasAudio || want.has(m.url)) continue;
      want.set(m.url, Math.max(0, leaf.src0 + (Math.max(st.time, leaf.t0) - leaf.t0) * leaf.rate));
      if (want.size >= MAX_VIDEOS) break;
    }
    for (const [url, el] of this.readySound) {
      if (want.has(url)) continue;
      el.removeAttribute('src');
      el.load();
      this.readySound.delete(url);
    }
    for (const [url, at] of want) {
      let el = this.readySound.get(url);
      if (!el) {
        el = document.createElement('audio');
        el.preload = 'auto';
        el.src = url;
        this.readySound.set(url, el);
      }
      if (Math.abs(el.currentTime - at) > 0.05) el.currentTime = at;
    }
  }

  detach() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.canvas = null;
    // the viewer is gone (back to the projects…): the native views go away too, or their last frame shows behind
    // the project list (a see-through page)
    nativePreview.leave();
  }

  invalidate() {
    this.dirty = true;
  }

  play() {
    const s = useEditor.getState();
    const end = projectDuration(s.clips);
    if (end <= 0) return;
    if (s.time >= end - 0.05) s.setTime(0);
    // Android: the picture is always the native one (his rule: no web preview there). Play waits until it is loaded
    // and the sound near the playhead has data (else that sound got stuck loading for its first seconds and fell
    // 0.6 s behind); only a project native refuses plays on the web
    if (nativePreview.enabled()) {
      const token = ++this.playToken;
      this.audioCtx ??= new AudioContext();
      this.audioCtx.resume().catch(() => {});
      void nativePreview
        .ensure()
        .then(async (ok) => {
          if (token !== this.playToken) return; // (paused meanwhile)
          // (right after an edit native's first part of the sound is ~0.3-1 s away: waited for, or the page's sound —
          // without the clip's voice effect — played until the next pause)
          if (ok && !nativePreview.hasSound) await nativePreview.soundSoon(1200, () => token !== this.playToken);
          if (token !== this.playToken) return;
          if (ok && !nativePreview.hasSound) await this.soundReady(800);
          if (token !== this.playToken) return;
          this.startPlay(ok);
        });
      return;
    }
    this.startPlay(false);
  }
  /** bumped by every play / pause: a play still waiting for the native preview is dropped by a pause */
  private playToken = 0;

  /** The <audio> elements that will sound at the playhead have data to play (or `ms` went by). */
  private async soundReady(ms: number) {
    this.prepSound();
    const els = [...this.readySound.values(), ...[...this.elements.values()].filter((e) => e.tagName === 'AUDIO')];
    const t0 = performance.now();
    while (performance.now() - t0 < ms && els.some((e) => e.readyState < 3 || e.seeking)) await new Promise((r) => setTimeout(r, 30));
  }

  private startPlay(native: boolean) {
    const s = useEditor.getState();
    this.timeAtStart = s.time;
    this.clockStart = performance.now();
    this.playStartedAt = this.clockStart;
    this.audioCtx ??= new AudioContext();
    this.audioCtx.resume().catch(() => {});
    s.setPlaying(true);
    // Android: the native engine plays the picture (lib/nativePreview.ts); the web keeps the sound
    nativePreview.onEnded = () => {
      const st = useEditor.getState();
      st.setTime(projectDuration(st.clips));
      this.pause();
    };
    if (!native) return;
    this.freeWebDecoders();
    nativePreview.activate(true, s.time);
    this.dirty = true;
  }

  /** The phone has few hardware video decoders (the S22 ran out at ~6): the native picture needs them, so the web's
   *  <video> elements (paused frames, clips got ready ahead) and the scrub decoder let theirs go before it starts;
   *  otherwise the native player can wait for one for ever. Sound comes back as <audio> (getElement). */
  private freeWebDecoders() {
    for (const [slot, el] of [...this.elements]) {
      if (el.tagName.toLowerCase() !== 'video') continue;
      el.pause();
      el.removeAttribute('src');
      el.load();
      this.elements.delete(slot);
    }
    if (this.scrubRelease) clearTimeout(this.scrubRelease);
    this.scrubRelease = null;
    releaseScrub();
  }

  pause() {
    this.playToken++;
    // native picture on screen: it stays up until native says which frame it left there, then the page draws that
    // same frame (else the paused picture jumped back ~0.1 s)
    const shown = nativePreview.active ? nativePreview.pauseShown() : null;
    if (!shown) nativePreview.deactivate();
    useEditor.getState().setPlaying(false);
    this.elements.forEach((el) => el.pause());
    this.stopFxVoices();
    this.dirty = true;
    if (shown) {
      const token = this.playToken;
      void shown.then((t) => {
        if (token !== this.playToken || useEditor.getState().playing) return;
        if (t !== null) useEditor.getState().setTime(t);
        nativePreview.deactivate();
        this.dirty = true;
      });
    }
    setTimeout(() => this.prepSound(), 300); // (ready for the next play)
  }

  toggle() {
    if (useEditor.getState().playing) this.pause();
    else this.play();
  }

  seek(t: number) {
    const s = useEditor.getState();
    s.setTime(t);
    nativePreview.seek(t);
    this.lastMove = performance.now();
    if (s.playing) {
      this.timeAtStart = Math.max(0, t);
      this.clockStart = performance.now();
      this.playStartedAt = this.clockStart;
    } else if (this.readySound.size) {
      if (this.prepTimer) clearTimeout(this.prepTimer);
      this.prepTimer = setTimeout(() => this.prepSound(), 250); // (moved while paused: ready at the new spot)
    }
    this.dirty = true;
  }
  private prepTimer: ReturnType<typeof setTimeout> | null = null;

  private getLeaves() {
    const { clips, tracks } = useEditor.getState();
    if (this.leavesClips !== clips || this.leavesTracks !== tracks) {
      this.leaves = flattenLeaves(clips, tracks);
      this.leafByKey = new Map(this.leaves.map((l) => [l.key, l]));
      this.slots = assignSlots(this.leaves);
      this.leavesClips = clips;
      this.leavesTracks = tracks;
    }
    return this.leaves;
  }

  private getElement(leaf: Leaf): HTMLMediaElement | null {
    const media = useEditor.getState().media.find((m) => m.id === leaf.clip.mediaId);
    if (!media || media.missing || !media.url) return null;
    // (while the native preview shows the picture, video clips only need their sound: <audio>, no video decoding)
    const kind = leaf.clip.type === 'audio' || nativePreview.active ? 'audio' : 'video';
    const src = kind === 'audio' ? media.url : previewUrl(media);
    const slot = this.slots.get(leaf.key)!;
    let el = this.elements.get(slot);
    if (!el || el.dataset.mediaId !== media.id || el.dataset.src !== src || el.tagName.toLowerCase() !== kind) {
      const was = el;
      if (was) {
        was.pause();
        was.removeAttribute('src');
        was.load();
      }
      // (only an <audio> takes a prepared sound, and takes it away: handed to <video> slots too, two clips of the same
      // file fought over one element, seeking it back and forth every frame — the «177 waits» on the S22)
      const ready = kind === 'audio' ? this.readySound.get(src) : undefined;
      if (ready) this.readySound.delete(src);
      el = ready ?? document.createElement(kind);
      el.dataset.mediaId = media.id;
      el.dataset.src = src;
      el.preload = 'auto';
      (el as HTMLVideoElement).playsInline = true;
      if (el.getAttribute('src') !== src) el.src = src;
      el.addEventListener('seeked', () => {
        // show this frame before seeking again (otherwise fast scrubbing never shows anything)
        this.undrawn.add(el!);
        this.dirty = true;
        // (Android says «seeked» a moment before the new frame can be drawn — HDR camera clips: the old one stayed on
        // screen while paused, S22 18 Dec — so it is drawn again shortly after)
        if (COARSE) for (const ms of [120, 400]) setTimeout(() => !el!.seeking && (this.dirty = true), ms);
      });
      el.addEventListener('loadeddata', () => (this.dirty = true));
      // (stuck loading while playing: put back in place as soon as it has data again, see sync)
      el.addEventListener('waiting', () => !el!.seeking && performance.now() - (this.natSeekAt.get(el!) ?? 0) > 1500 && this.natStalled.add(el!));
      this.elements.set(slot, el);
    }
    return el;
  }

  /** the photo the preview shows for this clip (decoded), for tiles drawn from it */
  shownPhoto(clipId: string): HTMLImageElement | null {
    return this.shownImage.get(clipId) ?? null;
  }
  private getImage(mediaId: string): HTMLImageElement | null {
    let img = this.images.get(mediaId);
    if (!img) {
      const media = useEditor.getState().media.find((m) => m.id === mediaId);
      if (!media || media.missing || !media.url) return null;
      img = new Image();
      const im = img;
      im.onload = () => {
        const ok = () => {
          this.decoded.add(im);
          this.dirty = true;
        };
        void Promise.all([im.decode().catch(() => {}), this.screenCopy(media, im)]).then(ok);
      };
      im.src = media.url;
      this.images.set(mediaId, img);
    }
    return img;
  }

  /**
   * Photo editor: every tool's result is a new picture, and each one stayed decoded here (with its screen copy) for good:
   * ~50 MB per 12 MP picture, so a few «Mejorar» / retouches in a row took Leo's memory from 0.65 to 1 GB on a Galaxy S22.
   * Pictures no clip shows any more are let go (undo brings one back from its file, the picture before stays on screen).
   */
  prunePictures(inUse: Set<string>) {
    for (const [id, im] of this.images) {
      if (inUse.has(id)) continue;
      this.images.delete(id);
      this.copies.get(im)?.close();
      this.copies.delete(im);
    }
  }

  private stopFxVoice(key: string) {
    const v = this.fxVoices.get(key);
    if (!v) return;
    try {
      v.node.stop();
    } catch {
      /* already stopped */
    }
    v.node.disconnect();
    this.fxVoices.delete(key);
  }

  private stopFxVoices() {
    for (const key of [...this.fxVoices.keys()]) this.stopFxVoice(key);
  }

  private stretched = new WeakMap<AudioBuffer, { rate: number; buf: AudioBuffer }>();
  /** The processed sound stretched to this speed with the same pitch (made once per sound and speed). */
  private stretchedFx(buffer: AudioBuffer, rate: number, ctx: AudioContext) {
    let s = this.stretched.get(buffer);
    if (!s || s.rate !== rate) {
      s = { rate, buf: stretchBuffer(buffer, rate, (c, n, sr) => ctx.createBuffer(c, n, sr)) };
      this.stretched.set(buffer, s);
    }
    return s.buf;
  }

  /** Plays the processed (voice effect) audio for a leaf through Web Audio. */
  private syncFx(leaf: Leaf, buffer: AudioBuffer, bufFrom: number, desired: number, vol: number) {
    const ctx = this.audioCtx;
    if (!ctx) return;
    const offset = desired - bufFrom; // source seconds into the processed sound
    // sped up / slowed down: the same pitch unless "Cambiar tono del audio"
    const keep = Math.abs(leaf.rate - 1) > 1e-3 && !leaf.clip.changePitch;
    let v = this.fxVoices.get(leaf.key);
    if (v && (v.buffer !== buffer || (v.k !== 1) !== keep)) {
      this.stopFxVoice(leaf.key);
      v = undefined;
    }
    if (v) {
      const pos = (v.offset + (ctx.currentTime - v.startCtx) * v.rate) / v.k;
      if (Math.abs(pos - offset) > 0.3) {
        this.stopFxVoice(leaf.key);
        v = undefined;
      }
    }
    if (!v) {
      if (offset < 0 || offset >= buffer.duration) return;
      const play = keep ? this.stretchedFx(buffer, leaf.rate, ctx) : buffer;
      const k = keep ? 1 / leaf.rate : 1;
      const node = ctx.createBufferSource();
      node.buffer = play;
      node.playbackRate.value = keep ? 1 : leaf.rate;
      const gain = ctx.createGain();
      node.connect(gain).connect(ctx.destination);
      node.start(0, offset * k);
      v = { node, gain, startCtx: ctx.currentTime, offset: offset * k, rate: keep ? 1 : leaf.rate, k, buffer };
      this.fxVoices.set(leaf.key, v);
    }
    v.gain.gain.value = vol;
  }

  private sync(time: number, playing: boolean) {
    const { media } = useEditor.getState();
    // Android, native picture with its own sound (the export's mix, in the same player: one clock): the page plays
    // nothing; its media elements let go (a <audio> on Android starts 0.1-0.25 s late and drifts off a second clock)
    if (nativePreview.nativeSound) {
      for (const [slot, el] of this.elements) {
        el.pause();
        el.removeAttribute('src');
        el.load();
        this.elements.delete(slot);
        this.undrawn.delete(el);
      }
      this.stopFxVoices();
      return;
    }
    const fxLive = new Set<string>();
    const resting = !this.scrubbing || performance.now() - this.lastMove > 180;
    // Only clips near the playhead keep a <video>: each one holds a hardware decoder, and phones have few
    // (with too many open, 4K falls back to slow software decoding). Some margin so cuts stay seamless.
    const leaves = this.getLeaves();
    const owners = slotOwners(leaves, this.slots, time, MAX_VIDEOS, (slot) => this.elements.has(slot));
    // the ones that aren't needed any more go first: their decoders are free for the new ones
    for (const [slot, el] of this.elements) {
      if (owners.has(slot)) continue;
      el.pause();
      el.removeAttribute('src');
      el.load();
      this.elements.delete(slot);
      this.undrawn.delete(el);
    }
    for (const leaf of owners.values()) {
      const clip = leaf.clip;
      const el = this.getElement(leaf);
      if (!el) continue;
      // on screen (its own time, or a transition at one of its edges); it only SOUNDS in its own time
      const active = time >= leaf.v0 && time < leaf.v1;
      const own = time >= leaf.t0 && time < leaf.t1;
      const srcLen = (el as HTMLVideoElement).duration || Infinity;
      const raw = leaf.src0 + (time - leaf.t0) * leaf.rate;
      const desired = Math.max(0, Math.min(srcLen - 0.04, raw));
      const holding = raw !== desired; // a transition past the footage's end / before its start: keep that frame
      const rate = Math.min(16, Math.max(0.0625, leaf.rate));
      if (!playing && el.playbackRate !== rate) el.playbackRate = rate;
      // the browser keeps the voice's pitch at other speeds, unless "Cambiar tono del audio"
      const keepPitch = !leaf.clip.changePitch;
      const pm = el as HTMLMediaElement & { preservesPitch?: boolean };
      if (pm.preservesPitch !== keepPitch) pm.preservesPitch = keepPitch;
      const vol = this.silent ? 0 : Math.min(1, Math.max(0, leafGain(leaf, time)));
      el.volume = vol;

      // voice effect: play the processed audio via Web Audio and mute the element
      let fxActive = false;
      if (leaf.fx !== 'none' && !leaf.muted && !leaf.hidden) {
        const m = media.find((x) => x.id === clip.mediaId);
        const srcEnd = leaf.src0 + (leaf.t1 - leaf.t0) * leaf.rate;
        // (Android with the native voice effects: native renders them for its sound; the page doesn't start its own
        // 30-60 s job for the few seconds it plays before native's mix arrives — the original sounds meanwhile)
        const nativeFx = nativePreview.enabled() && AI_FX_PAGE.has(leaf.fx) && localStorage.getItem('orion.nativeVoice') !== '0';
        const entry = m?.hasAudio && !nativeFx ? getPreviewFx(m, leaf.src0, srcEnd, leaf.fx) : undefined;
        if (entry?.status === 'ready' && entry.buffer) {
          fxActive = true;
          if (playing && active) {
            fxLive.add(leaf.key);
            this.syncFx(leaf, entry.buffer, entry.from, desired, vol);
          }
        }
      }
      el.muted = leaf.muted || leaf.hidden || fxActive || !own;

      if (active && holding) {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - desired) > 0.05 && !el.seeking) el.currentTime = desired;
      } else if (active) {
        if (playing) {
          // Keep in step without jumping: big drift → seek; small drift → speed up/slow down a bit.
          // (The main video itself drives the clock, see loop(), so it never needs this.)
          const drift = el.currentTime - desired;
          // just took over from another piece without having got ready for it: straight to its spot
          const entering = this.playingLeaf.get(el) !== leaf.key;
          this.playingLeaf.set(el, leaf.key);
          this.lastDrift.set(leaf.key, drift);
          this.lastDriftAt.set(leaf.key, performance.now());
          // native picture: its clock is steady, but on Android an <audio> lands 40-150 ms early on every seek / start
          // and small speed changes hardly take (they were only heard as the music speeding up / slowing down) →
          // the speed stays the clip's, and a drift is fixed by one jump with a lead learnt per element
          // (then a pause, so a seek still settling isn't chased by another one)
          if (nativePreview.active) {
            // the small drift left (tens of ms, heard as the music a little off the picture) is pulled in by the speed.
            // On Android every speed change loses ~20-40 ms of sound (measured on the S22: a step each time), so it
            // changes as rarely as possible: a fixed ±1.5 % only past 35 ms, back to the clip's speed within 8 ms
            const startedAt = this.natStartAt.get(el);
            const settled = (!startedAt || performance.now() - startedAt > 300) && !el.seeking;
            const pulling = this.natPull.get(el) ?? 0;
            const young = !!startedAt || (this.natBorn.get(el) ?? 0) > performance.now() - 3000;
            // (far off: 4 %; in its first 3 s a start that landed off is pulled in quicker: 3 %; later gently 1.5 %)
            const strength = (d: number) => (Math.abs(d) > 0.08 ? 0.04 : young ? 0.03 : 0.015);
            let pull = pulling;
            if (!settled) pull = 0;
            else if (pulling === 0 && Math.abs(drift) > 0.035) pull = (drift > 0 ? -1 : 1) * strength(drift);
            else if (pulling !== 0 && (Math.abs(drift) < 0.008 || Math.sign(drift) === Math.sign(pulling))) pull = 0;
            else if (pulling !== 0 && Math.abs(pulling) > 0.02 && Math.abs(drift) < 0.05 && !young) pull = Math.sign(pulling) * 0.015; // (near: gently)
            this.natPull.set(el, pull);
            const want = rate * (1 + pull);
            if (Math.abs(el.playbackRate - want) > 0.001) el.playbackRate = want;
            const lead = this.natLead.get(el) ?? 0;
            // only a real, lasting drift is fixed: on Android every jump makes the <audio> wait for data (measured on
            // the S22: 100-600 ms of silence each time), so jumping for 60-150 ms of drift every 0.8-2 s was heard as
            // the music pausing again and again; a drift that small is hardly heard, a pause always is
            const now = performance.now();
            const over = Math.abs(drift) > 0.25; // (tried 0.15: the jump itself made it wait ~0.7 s and land further off)
            if (!over) this.natOverSince.delete(el);
            else if (!this.natOverSince.has(el)) this.natOverSince.set(el, now);
            const lasting = over && now - (this.natOverSince.get(el) ?? now) > 600;
            const big = Math.abs(drift) > 0.6;
            // it got stuck loading and has data again: it is behind by however long that took → back in place now
            const unstuck = this.natStalled.has(el) && el.readyState >= 3 && !el.seeking;
            if (unstuck && Math.abs(drift) < 0.1) this.natStalled.delete(el);
            if ((unstuck && Math.abs(drift) >= 0.1) || ((lasting || big) && !el.seeking && el.readyState >= 3 && now - (this.natSeekAt.get(el) ?? 0) > 3000)) {
              this.natStalled.delete(el);
              this.natOverSince.delete(el);
              // (the drift left after the last jump says how much lead it needs; half of it, so it doesn't overshoot)
              const next = Math.max(0, Math.min(0.3, this.natSeekAt.has(el) ? lead - drift * 0.5 : 0));
              this.natLead.set(el, next);
              el.currentTime = desired + next;
              this.natSeekAt.set(el, performance.now());
            }
            if (el.paused) {
              // an <audio> on Android takes ~0.1-0.25 s to really start after play() while the clock already runs
              // (measured on the S22: a steady 165-190 ms behind for the whole play), and how long depends on the file:
              // it starts that much ahead, learnt per media file
              el.currentTime = desired + this.leadFor(el.dataset.mediaId);
              this.natStartAt.set(el, performance.now());
              this.natBorn.set(el, performance.now());
              this.natStartKey.set(el, el.dataset.mediaId ?? '');
              el.play().catch(() => {});
            } else {
              const at = this.natStartAt.get(el);
              if (at && performance.now() - at > 280) { // (before the speed pull starts at 0.3 s: what it sees is the start alone)
                // what is left a second in says how much ahead the next start of this kind should be
                this.natStartAt.delete(el);
                const key = this.natStartKey.get(el) || el.dataset.mediaId;
                const cur = this.leadFor(key, key?.startsWith('pre:') ? 0.06 : 0.17);
                if (Math.abs(drift) < 0.2) this.learnLead(key, cur - drift * 0.6); // (only clean measurements: big ones came from a stall or a jump)
              }
            }
          } else if (Math.abs(drift) > (entering ? 0.12 * Math.max(1, rate) : Math.max(0.35, 0.2 * rate))) {
            if (!el.seeking) el.currentTime = desired;
          } else {
            // (a dead zone and at most ±3 %: a bigger, constantly changing speed is heard as the music wobbling)
            const fix = Math.abs(drift) < 0.04 ? 0 : Math.max(-0.03, Math.min(0.03, -drift * 0.3));
            const target = Math.min(16, Math.max(0.0625, rate * (1 + fix)));
            if (Math.abs(el.playbackRate - target) > rate * 0.01) el.playbackRate = target;
          }
          if (el.paused) el.play().catch(() => {});
        } else {
          if (!el.paused) el.pause();
          // while dragging the <video> stays put (the scrub decoder shows the frames); as soon as the finger rests it
          // goes to that spot, so pressing play right after starts there, at once
          if (resting && Math.abs(el.currentTime - desired) > 0.02 && !el.seeking && !this.undrawn.has(el)) el.currentTime = desired;
        }
      } else {
        // pre-roll: get the next clip ready so there's no black flash at the cut
        const until = leaf.v0 - time;
        const first = Math.max(0, leaf.src0 - (leaf.t0 - leaf.v0) * leaf.rate);
        const lead = Math.min(LEAD, first / leaf.rate);
        if (playing && nativePreview.active && until > 0 && until < 1.5) {
          // native picture: the next piece's <audio> waits on its first sound and is started its learnt start delay
          // before the cut, so it really sounds at the cut (started earlier from an older spot it came in 100-190 ms
          // off and took seconds to be pulled in)
          if (el.paused && !el.seeking) {
            if (Math.abs(el.currentTime - first) > 0.03) el.currentTime = first;
            else if (until <= this.leadFor(`pre:${el.dataset.mediaId}`, 0.06)) {
              if (el.playbackRate !== rate) el.playbackRate = rate;
              this.natStartAt.set(el, performance.now());
              this.natBorn.set(el, performance.now());
              this.natStartKey.set(el, `pre:${el.dataset.mediaId}`);
              el.play().catch(() => {});
            }
          }
          continue;
        }
        if (playing && until > 0 && until <= lead) {
          if (el.paused && !el.seeking) {
            if (el.playbackRate !== rate) el.playbackRate = rate;
            if (Math.abs(el.currentTime - (first - until * leaf.rate)) > 0.1 * Math.max(1, rate)) el.currentTime = first;
            else el.play().catch(() => {});
          }
        } else {
          if (!el.paused) el.pause();
          const from = first - lead * leaf.rate;
          // (not while the finger drags: every seek takes the decoder away from the picture being looked for)
          if (resting && until > 0 && until < 1.5 && Math.abs(el.currentTime - from) > 0.05 && !el.seeking) el.currentTime = from;
        }
      }
    }
    for (const key of [...this.fxVoices.keys()]) if (!fxLive.has(key)) this.stopFxVoice(key);
  }

  /**
   * A big photo's copy at ~1.5× the preview's size, made from its FILE in a worker (lib/bitmapOff.ts: decoded and shrunk
   * off the main thread): drawn instead of the <img>, whose first draw and shrinking (gl.ts prepare) ran on the page — 0.16 + 0.27 s
   * frozen right after Retrato's save on a Galaxy S22. Zoomed past its pixels, the photo itself is drawn (render.ts).
   */
  private async screenCopy(m: MediaItem, im: HTMLImageElement) {
    const W = im.naturalWidth, H = im.naturalHeight, c = this.canvas;
    const k = (1.5 * Math.max(c?.width ?? 0, c?.height ?? 0, 1280)) / Math.max(W, H);
    if (k > 0.7 || !m.file?.size || m.animated || m.avatar || typeof createImageBitmap === 'undefined') return;
    try {
      const b = await bitmapOffPage(m.file, { resizeWidth: Math.round(W * k), resizeHeight: Math.round(H * k), resizeQuality: 'high' });
      // (a file whose orientation the bitmap reads otherwise than the <img>: not used)
      if (Math.abs(b.width / b.height - W / H) > 0.02) return void b.close();
      this.copies.set(im, b);
      colorPass.seed(b, b); // (it is its own screen-size copy for the colour pass)
    } catch {
      /* the <img> is drawn */
    }
  }

  private source = (clip: MediaClip, key: string): FrameSource | null => {
    if (clip.type === 'image') {
      // a tool has just closed: its result at screen size until the full-size file is written and decoded
      const draft = standInOf(clip.mediaId);
      if (draft) {
        const m = useEditor.getState().media.find((x) => x.id === clip.mediaId);
        const full = m && !isPending(m.url) ? this.getImage(clip.mediaId) : null;
        if (!full || !this.decoded.has(full)) return { image: draft, width: m?.width ?? draft.width, height: m?.height ?? draft.height, brief: true };
        dropStandIn(clip.mediaId);
      }
      const img = this.getImage(clip.mediaId);
      if (!img || !img.complete || !img.naturalWidth) return null;
      if (!this.decoded.has(img)) {
        const prev = this.shownImage.get(clip.id);
        return prev && prev.complete && prev.naturalWidth ? { image: prev, width: prev.naturalWidth, height: prev.naturalHeight } : null;
      }
      this.shownImage.set(clip.id, img);
      const m = useEditor.getState().media.find((x) => x.id === clip.mediaId);
      if (m?.avatar) {
        // «Avatar que habla»: drawn for this moment of its clip (eyes, mouth, head), the same code as the export
        const f = avatarFrame(m.avatar, this.desiredSrc(key, true), `p:${key}`);
        return { image: f, width: img.naturalWidth, height: img.naturalHeight };
      }
      if (m?.animated) {
        // animated sticker: the frame for this moment of the clip (its own time, so preview = export)
        const f = animFrame(m.url, this.desiredSrc(key, true));
        if (f) return { image: f, width: img.naturalWidth, height: img.naturalHeight };
      }
      // (the AI cut-outs and the relight work on the photo itself; the face effects don't: the faces are kept as
      // fractions and the effect is drawn at screen size, and the 12 MP original cost ~1 s frozen on opening, S22)
      const cp = clip.removeBg || (clip.aiFx && !isFaceFx(clip.aiFx.id)) || clip.relight?.on ? undefined : this.copies.get(img);
      photoFrameDrawn();
      return { image: cp ?? img, width: img.naturalWidth, height: img.naturalHeight, full: cp ? img : undefined };
    }
    const el = this.elementOf(key) as HTMLVideoElement | undefined;
    const elReady = !!el && el.readyState >= 2 && !!el.videoWidth;
    // dragging the playhead (or the <video> still catching up after it): fast scrub frames
    const elBehind = !!el && (el.seeking || Math.abs(el.currentTime - this.desiredSrc(key)) > 0.05);
    // (also right after pressing play, until the <video> is at the right frame: never an old frame, never a jump back)
    const behind = useEditor.getState().playing
      ? performance.now() - this.playStartedAt < 1500 && (!elReady || !!el?.seeking || Math.abs((el?.currentTime ?? 0) - this.desiredSrc(key)) > 0.25)
      : !elReady || elBehind;
    // a finger resting on the timeline: once the <video> is there, its sharp frame replaces the small one
    const sharp = this.scrubbing && performance.now() - this.lastMove > 180 && elReady && !elBehind;
    if (clip.type === 'video' && ((this.scrubbing && !sharp) || (behind && this.scrubActive))) {
      const media = useEditor.getState().media.find((m) => m.id === clip.mediaId);
      const f = media ? scrubFrame(media, this.desiredSrc(key), () => (this.dirty = true), this.canvas?.width ?? 0) : null;
      if (f) return { image: f, width: f.width, height: f.height, t: shownTime.get(f) };
    }
    if (!el || !elReady) return null;
    return { image: el, width: el.videoWidth, height: el.videoHeight };
  };

  /** Source time a leaf should show now. */
  private desiredSrc(key: string, loop = false) {
    this.getLeaves();
    const leaf = this.leafByKey.get(key);
    if (!leaf) return 0;
    const t = this.currentTime;
    if (loop) return leaf.src0 + (t - leaf.t0) * leaf.rate; // animated stickers loop for as long as the clip lasts
    const m = useEditor.getState().media.find((x) => x.id === leaf.clip.mediaId);
    return Math.max(0, Math.min((m?.duration ?? Infinity) - 0.04, leaf.src0 + (t - leaf.t0) * leaf.rate));
  }
  private currentTime = 0;
  /** scrub frames are used until the full-quality <video> frame is back after a drag */
  private get scrubActive() {
    return this.scrubRelease !== null;
  }

  /** Timeline time according to the playing main video (null if there's none to follow). */
  private masterTime(prev: number): number | null {
    let best: Leaf | null = null;
    for (const leaf of this.getLeaves()) {
      if (leaf.clip.type !== 'video' || leaf.hidden || prev < leaf.t0 || prev >= leaf.t1) continue;
      if (!best || (leaf.clip.trackId === 'main' && best.clip.trackId !== 'main')) best = leaf;
    }
    if (!best) return null;
    const el = this.elementOf(best.key);
    if (!el || el.paused || el.seeking || el.readyState < 3) return null;
    const t = best.t0 + (el.currentTime - best.src0) / best.rate;
    // ignore it right after a seek or when it's somewhere else
    if (t < best.t0 - 0.05 || t > best.t1 + 0.1 || Math.abs(t - prev) > 0.5 * Math.max(1, best.rate)) return null;
    return t;
  }

  /** A video on screen at this time isn't playing from the right spot yet. */
  private videosNotReady(time: number) {
    for (const leaf of this.getLeaves()) {
      if (leaf.clip.type !== 'video' || leaf.hidden || time < leaf.v0 || time >= leaf.v1) continue;
      const el = this.elementOf(leaf.key);
      if (!el) return true;
      if (el.seeking || el.readyState < 3) return true;
      const want = leaf.src0 + (time - leaf.t0) * leaf.rate;
      if (Math.abs(el.currentTime - want) > 0.25 && want < (el.duration || Infinity) - 0.05) return true;
    }
    return false;
  }

  /** True while a visible video at this time is still seeking/loading (its frame isn't available yet). */
  private waitingForFrames(time: number) {
    if (this.scrubbing) return false;
    for (const leaf of this.getLeaves()) {
      if (leaf.clip.type !== 'video' || leaf.hidden || time < leaf.v0 || time >= leaf.v1) continue;
      const el = this.elementOf(leaf.key);
      if (!el || el.seeking || el.readyState < 2) return true;
    }
    return false;
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const s = useEditor.getState();
    let time = s.time;
    if (!s.playing && this.showTime !== null) time = this.showTime;
    this.currentTime = time;
    const nat = nativePreview.active;
    if (s.playing && nat) {
      // the native player is the clock (the web plays the sound along with it)
      time = nativePreview.clock();
      const frame = Math.floor(time * Math.max(1, s.settings.fps));
      if (frame === this.lastFrame && !this.dirty) return;
      this.lastFrame = frame;
      const end = projectDuration(s.clips);
      if (time >= end) {
        time = end;
        s.setTime(end);
        this.pause();
      } else s.setTime(time);
    } else if (s.playing) {
      const now = performance.now();
      time = this.timeAtStart + (now - this.clockStart) / 1000;
      // The video only changes once per frame of the project: on 90–120 Hz phones, drawing and updating the whole
      // app on every screen refresh was 3–4× the work for nothing.
      // Starting: until the videos on screen are really at the playhead the clock doesn't run, so playback starts
      // exactly where you are instead of skipping ahead (or showing an older frame) while a 4K video seeks.
      if (now - this.playStartedAt < 1500 && this.videosNotReady(s.time)) {
        time = s.time;
        this.timeAtStart = time;
        this.clockStart = now;
      }
      const frame = Math.floor(time * Math.max(1, s.settings.fps));
      if (frame === this.lastFrame && !this.dirty) return;
      this.lastFrame = frame;
      // The main video drives the clock: every decoded frame is shown, in order, even at 5x–10x.
      // If the computer can't decode that fast, playback goes a little slower instead of jumping.
      const master = this.masterTime(s.time);
      if (master !== null) {
        time = Math.max(s.time, master);
        this.timeAtStart = time;
        this.clockStart = now;
      }
      const end = projectDuration(s.clips);
      if (time >= end) {
        time = end;
        s.setTime(end);
        this.pause();
      } else s.setTime(time);
    }
    if (nat && !s.playing && time !== this.natShown) {
      this.natShown = time;
      nativePreview.seek(time);
      this.dirty = true;
    }
    this.sync(time, s.playing && !(nat && nativePreview.waiting));
    if (!this.canvas) {
      this.undrawn.clear();
      return;
    }
    // native is starting: the web's last frame (the right one, where play was pressed) stays on top until the native
    // picture moves; under it the native views may still show an old frame (another spot, another project)
    if (nat && nativePreview.waiting) {
      nativePreview.place(this.canvas);
      this.dirty = true;
      return;
    }
    if (!s.playing && !this.dirty) return;
    // Keep showing the previous frame while a video seeks (instead of flashing black),
    // unless it takes too long (e.g. a file that can't be decoded).
    if (!nat && this.waitingForFrames(time)) {
      const now = performance.now();
      this.notReadySince ??= now;
      if (now - this.notReadySince < 600) {
        this.dirty = true;
        return;
      }
    }
    this.notReadySince = null;
    this.dirty = false;
    const ctx = this.canvas.getContext('2d')!;
    // computers: always the best scaling (cheap for them, and it shows when zooming in on the view); phones save
    // that work while playing
    ctx.imageSmoothingQuality = s.playing && COARSE ? 'medium' : 'high';
    const vis = this.visible;
    ctx.save();
    if (vis) {
      ctx.beginPath();
      ctx.rect(vis.x, vis.y, vis.w, vis.h);
      ctx.clip();
    }
    setVisibleArea(vis, this.canvas);
    const canvas = this.canvas;
    const paint = (overNative: boolean) =>
      (this.hits = renderFrame(ctx, canvas.width, canvas.height, {
        time,
        tracks: s.tracks,
        clips: s.clips,
        settings: s.settings,
        getSource: this.source,
        pool: this.pool,
        overNative,
      }));
    // paused or dragging: «Quitar fondo» / «Efectos IA» with the matte of the native model, as while playing
    // (lib/pausedMatte.ts)
    if (!s.playing && !nat) setNativeCut(cutOf(this.scrubbing, nativePreview.pendingHide, () => this.invalidate()));
    else if (s.playing) forgetDrag();
    paint(nat);
    setNativeCut(null);
    // it isn't here yet: the last native picture stays on screen until it is
    const held = !nat && nativePreview.pendingHide && cutWaiting();
    if (held) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      paint(true);
    }
    setVisibleArea(null, null);
    if (nat) nativePreview.place(this.canvas);
    else if (!held) nativePreview.webDrew();
    this.undrawn.clear();
    // selection box with corner handles (preview only)
    if (!s.playing) {
      const hp = this.handlePx;
      ctx.save();
      const fx = fixedOnViewer();
      for (const h of this.hits) {
        if (!s.selectedIds.includes(h.clipId) || fx.locked.has(h.clipId)) continue;
        // the photo editor's base picture: a thin outline only (it can't be moved or resized there)
        if (fx.still.has(h.clipId)) continue;
        if (h.clipId === this.maskClip && s.clips.some((c) => c.id === h.clipId && c.type !== 'text' && (c as { mask?: unknown }).mask)) continue;
        ctx.save();
        ctx.translate(h.cx, h.cy);
        ctx.rotate((h.rotation * Math.PI) / 180);
        ctx.strokeStyle = selColor();
        ctx.lineWidth = Math.max(1.5, hp / 5);
        ctx.strokeRect(-h.w / 2, -h.h / 2, h.w, h.h);
        ctx.fillStyle = '#ffffff';
        ctx.lineWidth = Math.max(1, hp / 6);
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          ctx.beginPath();
          ctx.arc((sx * h.w) / 2, (sy * h.h) / 2, hp / 2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }

        ctx.restore();
        // rotation handle (videos and photos), drawn in canvas space
        if (s.clips.some((c) => c.id === h.clipId && c.type !== 'text')) {
          const W = this.canvas.width;
          const H = this.canvas.height;
          const q = rotHandlePos(h, hp, W, H);
          const a = (h.rotation * Math.PI) / 180;
          const e = { x: h.cx + (h.h / 2) * Math.sin(a), y: h.cy - (h.h / 2) * Math.cos(a) };
          ctx.lineWidth = Math.max(1.5, hp / 5);
          ctx.strokeStyle = selColor();
          ctx.beginPath();
          ctx.moveTo(e.x, e.y);
          ctx.lineTo(q.x, q.y);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(q.x, q.y, hp * 0.75, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(q.x, q.y, hp * 0.38, -Math.PI * 0.2, Math.PI * 1.3);
          ctx.strokeStyle = '#0b5563';
          ctx.lineWidth = Math.max(1, hp / 7);
          ctx.stroke();
        }
      }
      ctx.restore();
    }
    ctx.restore(); // the visible-part clip
  };
}

/** The selection frame's colour: the theme's --hi (white on dark themes; Rafa 23 dic 2026: picked = white). */
const selColor = () => getComputedStyle(document.documentElement).getPropertyValue('--hi').trim() || '#ffffff';

export const player = new PreviewEngine();
// measuring hook for scripts/preview-check.mjs: the drift (s) of each piece sounding right now (updated in the last
// 0.3 s) and whether native drives the picture
(globalThis as Record<string, unknown>).__leoSync = () => {
  const now = performance.now();
  const fresh = [...player.lastDrift.entries()].filter(([k]) => now - (player.lastDriftAt.get(k) ?? 0) < 300);
  // (native sound: the sound-vs-picture offset native measures in its player, and how far the page's clock — texts,
  // stickers — is off native's)
  const nat = nativePreview.nativeSound;
  return {
    native: nativePreview.active,
    nativeSound: nat,
    drift: nat ? (nativePreview.av === null ? [] : [nativePreview.av]) : fresh.map(([, d]) => d),
    page: nat ? nativePreview.pageErr : null,
    mixMs: nativePreview.mixMs,
    media: useEditor.getState().media.map((m) => ({ name: m.name, kind: m.kind, uri: m.sourceUri, file: !!m.file, size: m.file?.size, missing: m.missing, animated: m.animated, avatar: m.avatar })),
  };
};
// (for device tests over CDP: play / scrub without touching the screen)
(window as unknown as { __orionPlayer?: PreviewEngine }).__orionPlayer = player;

/**
 * Where the rotation handle goes: just above the box, or just inside its top edge when the box
 * fills the frame (the usual case for a full-screen video) so it's always reachable.
 */
export function rotHandlePos(h: HitBox, hp: number, W: number, H: number) {
  const a = (h.rotation * Math.PI) / 180;
  const at = (d: number) => ({ x: h.cx + d * Math.sin(a), y: h.cy - d * Math.cos(a) });
  const out = at(h.h / 2 + hp * 2.6);
  const m = hp * 1.2;
  if (out.x > m && out.x < W - m && out.y > m && out.y < H - m) return out;
  return at(Math.max(0, h.h / 2 - hp * 2.6));
}

// Redraw whenever the project changes
useEditor.subscribe((s, prev) => {
  if (
    s.clips !== prev.clips ||
    s.tracks !== prev.tracks ||
    s.settings !== prev.settings ||
    s.time !== prev.time ||
    s.media !== prev.media ||
    s.selectedIds !== prev.selectedIds ||
    s.playing !== prev.playing
  ) {
    player.invalidate();
  }
});

// photo editor: pictures no clip shows are let go a moment after the change (not on every undo step of a quick run)
let pruneSoon = 0;
useEditor.subscribe((s, prev) => {
  if (s.clips === prev.clips || s.settings.mode !== 'photo') return;
  clearTimeout(pruneSoon);
  pruneSoon = window.setTimeout(() => {
    const st = useEditor.getState();
    if (st.settings.mode === 'photo') player.prunePictures(new Set(st.clips.map((c) => (c as { mediaId?: string }).mediaId).filter((x): x is string => !!x)));
  }, 2000);
});

// Redraw once AI models / processed audio are ready
onSegmenterChange(() => player.invalidate());
onFacesChange(() => player.invalidate());
onFxKeptStale(() => player.invalidate());
setPreviewPool((player as unknown as { pool: unknown }).pool);
onObjectMasks(() => player.invalidate());
onFxReady(() => player.invalidate());
// "Nitidez al ampliar" turned on / off in Configuración
usePrefs.subscribe((p, prev) => p.sharpZoom !== prev.sharpZoom && player.invalidate());
// a text's font arrived after it was drawn with the fallback: draw it again
onFontLoaded(() => player.invalidate());
onGlTransitions(() => player.invalidate());
// sound while dragging the playhead (if turned on in Configuración)
useEditor.subscribe((s, prev) => {
  if (s.time !== prev.time && !s.playing) player.scrubSound(s.time);
});

// background work (filmstrips, waveforms) pauses while something plays
useEditor.subscribe((s, prev) => {
  if (s.playing !== prev.playing) setForeground('play', s.playing);
});
