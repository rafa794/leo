/**
 * Android's native preview (phase 4 of the native plan, docs/agents/native-inventory.md): while playing and while the
 * playhead is dragged, the videos / photos / background are played by the native engine (NativePreview.java, the
 * same compositions as the native export) on a surface under the WebView; the page turns the viewer transparent and
 * draws only what lies over them (texts, stickers, selection). The sound is the export's mix played by native in the
 * picture's own player (one clock, see mixSound); until that mix is ready the page plays it with <audio> elements. When
 * the project has something native can't do yet, the web preview plays it as before (the reason goes to engineLog).
 * Paused, the web preview draws the frame (selection handles need it).
 */
import { Capacitor } from '@capacitor/core';
import { projectDuration, useEditor } from '../store/editor';
import { prefs } from '../store/prefs';
import { noteEngine } from './engineLog';
import type { ExportJob } from './exporter';

type Plugin = NonNullable<typeof import('./nativeExport').nativePlugin>;
const ON_ANDROID = Capacitor.getPlatform() === 'android';

class NativePreviewState {
  /** the native picture is what the viewer shows (playing / scrubbing through it) */
  active = false;
  private plugin: Plugin | null = null;
  private loadedFor: unknown[] | null = null;
  private loading: Promise<boolean> | null = null;
  private refused: unknown[] | null = null;
  /** native clock: last reported time, and when it came (extrapolated while playing) */
  private t = 0;
  private tAt = 0;
  private natPlaying = false;
  private placed = '';
  /** set when the web preview took over again: the viewer stays transparent until the web drew a full frame */
  pendingHide = false;
  onEnded: (() => void) | null = null;
  /** native has the project's mixed sound and plays it with the picture (the page plays none) */
  private sound = false;
  /** how long the last mix took (ms), and the last sound-vs-picture offset native measured (s), for preview-check */
  mixMs = 0;
  /** the loaded project's whole sound is mixed (or the mix gave up): «Preparando tus clips» waits for it */
  soundDone = false;
  /** native has a first part of the sound (the stretch around the playhead): enough to play at once */
  soundStarted = false;
  av: number | null = null;
  /** the page's clock minus native's report when it arrived (s): how far texts / stickers are off the picture */
  pageErr: number | null = null;

  /** Native plays the sound too: the page's <audio> elements stay silent / released. */
  get nativeSound() {
    return this.active && this.sound;
  }
  /** the loaded project's sound is native's (whether or not it is playing now) */
  get hasSound() {
    return this.sound && this.same(this.loadedFor);
  }
  /** native has the project as it is now (dragging the playhead can show its frames at once) */
  get ready() {
    return this.enabled() && !!this.plugin && this.same(this.loadedFor);
  }

  enabled() {
    // photo projects are drawn by the page's canvas: loading them in Media3 + mixing their (silent) sound only held
    // «Preparando foto» up to ~6 s on every open (Rafa 25 Dec 2026)
    return ON_ANDROID && prefs().nativePreview && useEditor.getState().settings.mode !== 'photo';
  }

  private key() {
    const s = useEditor.getState();
    return [s.clips, s.tracks, s.settings, s.media];
  }

  private same(a: unknown[] | null) {
    const k = this.key();
    return !!a && a.length === k.length && a.every((v, i) => v === k[i]);
  }

  /** The native preview has the project as it is now (loads it when not); false = the web preview plays it. */
  ensure(): Promise<boolean> {
    if (!this.enabled()) return Promise.resolve(false);
    if (this.same(this.loadedFor)) return Promise.resolve(true);
    if (this.same(this.refused)) return Promise.resolve(false);
    if (this.loading) return this.loading;
    const key = this.key();
    this.loading = (async () => {
      try {
        const nx = await import('./nativeExport');
        if (!nx.nativePlugin) return false;
        if (!this.plugin) {
          this.plugin = nx.nativePlugin;
          void this.plugin.addListener('previewTime', (e) => {
            // The reports arrive unevenly (bridge delay, a unit's player starting at a cut), so a clock reset on
            // each one jumps back and forth and the sound following it speeds up / slows down. Keep our own steady
            // clock and pull it gently towards the reports; only a real jump (seek, long stall) moves it at once.
            const now = performance.now();
            const ours = this.natPlaying ? this.t + (now - this.tAt) / 1000 : this.t;
            const err = e.t - ours;
            if (this.natPlaying && e.playing) this.pageErr = -err;
            this.av = e.av ?? null;
            this.t = !this.natPlaying || !e.playing || Math.abs(err) > 0.25 ? e.t : ours + err * 0.08;
            this.tAt = now;
            this.natPlaying = e.playing;
            // its picture moves: from now on it is what the viewer shows (see activate)
            if (e.playing && this.active) document.documentElement.classList.add('native-preview');
          });
          void this.plugin.addListener('previewEnded', () => this.onEnded?.());
          void this.plugin.addListener('previewError', (e) => {
            noteEngine('preview', 'web', `native preview failed: ${e.error}`);
            this.refused = this.key();
            this.loadedFor = null;
            this.deactivate();
          });
        }
        const s = useEditor.getState();
        // videos that live only in the page are copied once to a file native can read (as the export does)
        const job: ExportJob = await nx.stageForNative({ clips: s.clips, tracks: s.tracks, media: s.media, settings: s.settings }, s.settings.fps || 30, undefined, true);
        const { width: W, height: H, fps } = s.settings;
        // the preview's size: 720 on its shorter side (his choice, 18 Dec: 540 looked soft), 360 with the low preview
        // quality. Paused, the page draws the original
        const k = Math.min(1, (prefs().previewQuality === 'low' ? 360 : 720) / Math.min(W, H));
        const args = nx.nativePreviewArgs(job, Math.max(2, Math.round((W * k) / 2) * 2), Math.max(2, Math.round((H * k) / 2) * 2), fps || 30);
        if (typeof args === 'string') {
          noteEngine('preview', 'web', args);
          this.refused = key;
          return false;
        }
        // the store changed but native would get exactly the same (media metadata written after an open: sizes,
        // thumbnails…): keep what it has, sound included (a reload dropped the mixed sound and the page played it, 18 Dec)
        const sig = JSON.stringify([args, W, H]);
        const audioSig = JSON.stringify([s.clips, s.tracks, s.media.map((m) => [m.id, m.sourceUri, m.duration, m.file?.size])]);
        if (this.loadedFor && sig === this.loadedSig && audioSig === this.loadedAudio) {
          this.loadedFor = key;
          return true;
        }
        await this.plugin.previewLoad({ ...args, at: s.time });
        this.sound = false;
        this.loadedFor = key;
        this.loadedSig = sig;
        this.loadedAudio = audioSig;
        this.mixSound(nx, key);
        return true;
      } catch (e) {
        console.warn('[LeoPreview] load failed', e);
        noteEngine('preview', 'web', `native preview load failed: ${String(e)}`);
        this.refused = key;
        // a video deleted from the gallery: if the project keeps its own copy, that copy is used from now on; if
        // not, it leaves the project (his choice) — then native loads again (the project changed, so it isn't refused)
        const gone = /source missing: (\S+)/.exec(String(e))?.[1];
        if (gone) {
          const st = useEditor.getState();
          const hit = st.media.filter((x) => x.sourceUri === gone);
          for (const m of hit) {
            if (m.file) st.updateMedia(m.id, { sourceUri: undefined });
            else st.removeMedia(m.id);
          }
          if (!hit.length) return false; // (nothing to fix: no loop)
          // (the same load goes on with the fixed project: play waits for it instead of starting on the web)
          return await new Promise<boolean>((done) =>
            setTimeout(() => {
              this.loading = null;
              void this.ensure().then(done);
            }, 0),
          );
        }
        return false;
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }

  private pendingMix: { path: string; dur: number; from?: number; until?: number } | null = null;

  /**
   * The sound: the export's mix, played by native in the same player as the picture (one clock, the sound's). Made in
   * the background after a load (seconds on long projects: play doesn't wait for it); until it is there — or if it
   * fails — the page plays the sound with <audio> elements as before. Handed over only while paused (native makes
   * its players again with it).
   */
  private mixSound(nx: typeof import('./nativeExport'), key: unknown[]) {
    const s = useEditor.getState();
    const t0 = performance.now();
    this.pendingMix = null;
    this.soundDone = false;
    this.soundStarted = false;
    this.soundFailed = false;
    const job = { clips: s.clips, tracks: s.tracks, media: s.media, settings: s.settings };
    // first the 5 s from the playhead (a play right after opening / an edit sounds native at once), on long projects
    // then 30 s ahead of it, then all. Unchanged 5 s chunks come from the previous mix (only edited ones are mixed).
    const dur = projectDuration(s.clips);
    const at = s.time;
    const passes: ([number, number] | undefined)[] = [];
    if (dur > 10) passes.push([Math.max(0, at - 0.5), at + 5]);
    if (dur > 60) passes.push([Math.max(0, at - 0.5), at + 30]);
    passes.push(undefined);
    const take = (mix: { path: string; dur: number; from?: number; until?: number }, all: boolean, ms: number) => {
      if (this.loadedFor !== key) return; // (the project changed meanwhile: its own mix comes)
      console.info(`[LeoPreview] sound ${all ? 'mixed' : 'part mixed'} in ${ms} ms (${mix.dur.toFixed(1)} s)`);
      this.soundStarted = true;
      if (all) (this.mixMs = ms), (this.soundDone = true);
      this.pendingMix = mix;
      this.sendMix();
    };
    const fail = (e: unknown) => ((this.soundDone = this.soundFailed = true), noteEngine('preview', 'web', `preview sound mix failed: ${String(e)}`));
    void (async () => {
      try {
        for (const p of passes) {
          if (this.loadedFor !== key) return;
          const mix = await nx.writePreviewMix(job, p, this.mixChunks);
          take({ path: mix.path, dur: mix.dur, ...(!mix.whole && p && { from: p[0], until: p[1] }) }, mix.whole, Math.round(performance.now() - t0));
          if (mix.whole) return; // (every chunk was there already)
        }
      } catch (e) {
        fail(e);
      }
    })();
  }

  /** mixed sound chunks kept between mixes (an edit re-mixes only the chunks it changed) */
  private mixChunks: import('./nativeExport').MixChunks = new Map();

  /** Waits (at most `ms`) for native's first part of the sound while it is being mixed. */
  async soundSoon(ms: number, stop: () => boolean) {
    const t0 = performance.now();
    while (!this.hasSound && !this.soundFailed && performance.now() - t0 < ms && !stop()) await new Promise((r) => setTimeout(r, 25));
  }
  private soundFailed = false;

  private sendMix() {
    const mix = this.pendingMix;
    if (!mix || !this.plugin) return;
    this.pendingMix = null;
    // (playing with the page's sound right now: it stays so until the next pause; playing with native's quick first
    // mix: native swaps it in and goes on from where it is)
    // (but a clip with a voice effect sounds without it on the page: once the WHOLE mix is there — a partial one is
    // around where the playhead was — native takes over at once, a short stop instead of the wrong voice)
    const st = useEditor.getState();
    const fx = st.clips.some((c) => ['isolate', 'remove-voice', 'enhance', 'enhance-pro'].includes((c as { audioFx?: string }).audioFx ?? ''));
    if (st.playing && this.active && !this.sound && (mix.until !== undefined || !fx)) {
      this.pendingMix = mix;
      return;
    }
    void this.plugin.previewAudio(mix).then(() => (this.sound = true));
  }

  /** Puts the native surface where the viewer's canvas is (called every frame while active; sends only changes). */
  place(canvas: HTMLCanvasElement) {
    if (!this.plugin) return;
    const r = canvas.getBoundingClientRect();
    const k = `${r.left.toFixed(1)},${r.top.toFixed(1)},${r.width.toFixed(1)},${r.height.toFixed(1)}`;
    if (k === this.placed) return;
    this.placed = k;
    void this.plugin.previewPlace({ x: r.left, y: r.top, w: r.width, h: r.height, bg: pageColour() });
  }

  /** The viewer shows the native picture from now on (playing from `at`, or resting there while scrubbing). */
  activate(play: boolean, at: number) {
    if (!this.plugin) return;
    this.active = true;
    this.pendingHide = false;
    this.placed = ''; // (the views may be new: send where the viewer is on the first frame again)
    this.t = at;
    this.tAt = performance.now();
    this.natPlaying = false; // (until native reports its picture really moving: see `waiting`)
    // (playing: the viewer turns see-through only once the native picture moves, from the first report that says so;
    // until then its views may hold an old frame)
    if (!play) document.documentElement.classList.add('native-preview');
    if (play) void this.plugin.previewPlay({ at });
    else void this.plugin.previewSeek({ at });
  }

  /** Back to the web preview (it draws the next frame; the viewer turns opaque once it has). */
  deactivate() {
    if (!this.active) return;
    this.active = false;
    this.pendingHide = true;
    this.natPlaying = false;
    void this.plugin?.previewPause();
    this.sendMix(); // (a mix that came while playing)
  }

  /**
   * Playing natively, then paused: native pauses and says the time of the frame it left on screen (null when it
   * wasn't showing or didn't answer). The page then draws the paused frame there: its own clock was ~0.1 s behind the
   * native picture, so the paused frame jumped back 3 frames (S22, 19 Dec).
   */
  async pauseShown(): Promise<number | null> {
    if (!this.active || !this.plugin) return null;
    const r = await this.plugin.previewPause().catch(() => null);
    return typeof r?.t === 'number' && Number.isFinite(r.t) ? Math.max(0, r.t) : null;
  }

  /** Called after the web preview drew a whole frame: the native surface may go behind it again. */
  webDrew() {
    if (!this.pendingHide) return;
    this.pendingHide = false;
    document.documentElement.classList.remove('native-preview');
  }

  /** The viewer left the screen: native views released and the page opaque again (it loads again when needed). */
  leave() {
    this.active = false;
    this.pendingHide = false;
    this.natPlaying = false;
    this.placed = '';
    this.loadedFor = null;
    document.documentElement.classList.remove('native-preview');
    if (this.plugin) void this.plugin.previewStop().catch(() => {});
  }

  private parkTimer = 0;
  /** what native was last loaded with (see ensure) */
  private loadedSig = '';
  private loadedAudio = '';
  /** Paused, web preview showing: native puts its players at the playhead (hidden) so the next play only resumes. */
  parkSoon(at: number) {
    clearTimeout(this.parkTimer);
    if (this.active || !this.ready) return;
    this.parkTimer = window.setTimeout(() => {
      if (!this.active && this.ready && !useEditor.getState().playing) void this.plugin?.previewPark({ at }).catch(() => {});
    }, 150);
  }

  seek(at: number) {
    if (!this.active || !this.plugin) return;
    this.t = at;
    this.tAt = performance.now();
    void this.plugin.previewSeek({ at });
  }

  /** Playing natively but its picture hasn't started moving yet: the sound waits too (else it starts ~0.5 s early
   *  and the speed corrections that catch it up are heard as the music speeding up / slowing down). */
  get waiting() {
    return this.active && !this.natPlaying;
  }

  /** The native clock (seconds), extrapolated between its reports. */
  clock() {
    return this.natPlaying ? this.t + (performance.now() - this.tAt) / 1000 : this.t;
  }
}

/** The page's background colour as #rrggbb (Android paints it around the native surface). */
function pageColour(): string | undefined {
  const c = getComputedStyle(document.body).backgroundColor;
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c);
  return m ? '#' + [m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('') : undefined;
}

export const nativePreview = new NativePreviewState();


// paused moves of the playhead (and the stop at the end) park the native players there
if (ON_ANDROID)
  useEditor.subscribe((s, p) => {
    if (!s.playing && (s.time !== p.time || p.playing)) nativePreview.parkSoon(s.time);
  });
