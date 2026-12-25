import { useSyncExternalStore } from 'react';

/**
 * Opening a photo project (phones, Rafa 25 Dec 2026): its cover (the photo at 640 px, already decoded in the project
 * list) is shown in the preview at once, instead of a black box for ~1.5 s while the photo is read, decoded and first
 * drawn; the player takes it away as soon as the real picture is on screen (never more than a few seconds).
 */
let url: string | null = null;
let timer = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** a new photo project's shape, from its cover (upright), so the empty project has the photo's format at once */
export let openCoverSize: { width: number; height: number } | null = null;
export function measureOpenCover(u: string) {
  openCoverSize = null;
  const i = new Image();
  i.onload = () => {
    const k = 1080 / Math.max(i.naturalWidth, i.naturalHeight);
    openCoverSize = { width: Math.round(i.naturalWidth * k), height: Math.round(i.naturalHeight * k) };
  };
  i.src = u;
}

export function setOpenCover(u: string | null | undefined) {
  url = u || null;
  clearTimeout(timer);
  if (url) timer = window.setTimeout(clearOpenCover, 5000);
  emit();
}

/** a sharper cover, only while one is still showing (never brings a cleared cover back) */
export function upgradeOpenCover(u: string) {
  if (url) (url = u), emit();
}

export function clearOpenCover() {
  openCoverSize = null; // used once (a later new photo from the system picker has none)
  if (!url) return;
  url = null;
  emit();
}

/** the player calls it when a real photo frame is drawn: away once that frame is painted */
export function photoFrameDrawn() {
  if (url) requestAnimationFrame(() => requestAnimationFrame(clearOpenCover));
}

export const useOpenCover = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => url,
  );
