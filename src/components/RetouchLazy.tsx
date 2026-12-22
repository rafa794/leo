import { lazy, Suspense, useEffect, useState } from 'react';
import type { RetouchTab } from './RetouchDialog';
import { MAIN_TRACK, useEditor } from '../store/editor';

/**
 * Retrato + the makeup engine (~155 KB) load only the first time Retrato is opened, not at every app start.
 * Import `openRetouch` / the host from here, never `RetouchDialog` directly (that would put it back in the main bundle).
 */
export type { RetouchTab };
const load = () => import('./RetouchDialog');
const Dialog = lazy(load);
let mount: (() => void) | null = null;

export function openRetouch(clipId: string, tab: RetouchTab = 'auto') {
  mount?.();
  void load().then((m) => m.openRetouch(clipId, tab)); // queued until the dialog has mounted
}

export default function RetouchLazy() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    mount = () => setOn(true);
    return () => void (mount = null);
  }, []);
  // a photo open in the photo editor: its faces are found in the background (~1.5 s later), so Retrato opens at once
  useEffect(() => {
    let t = 0, last = '';
    const check = () => {
      const s = useEditor.getState();
      if (s.settings.mode !== 'photo') return;
      const base = s.clips.find((c) => c.trackId === MAIN_TRACK);
      const m = base && 'mediaId' in base ? s.media.find((x) => x.id === base.mediaId) : undefined;
      if (!base || !m || m.kind !== 'image') return;
      const k = `${base.id}|${m.id}`;
      if (k === last) return;
      last = k;
      clearTimeout(t);
      t = window.setTimeout(() => {
        void load().then((mod) => mod.prefetchFaces(base.id));
        // and Filtros / Efectos' passes, so their first tiles don't stop the page
        void import('../lib/lookPreview').then((m) => m.warmLooks());
      }, 300); // (soon: she often goes straight into Maquillaje, and the face takes ~2 s cold)
    };
    check();
    const un = useEditor.subscribe(check);
    return () => (un(), clearTimeout(t));
  }, []);
  return on ? (
    <Suspense fallback={null}>
      <Dialog />
    </Suspense>
  ) : null;
}
