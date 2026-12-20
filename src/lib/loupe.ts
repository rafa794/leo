/**
 * The painting loupe: while a FINGER (or pen) paints on a surface marked `data-loupe`, a round magnified view of what
 * is under it appears in the top corner on the other side, so the finger never hides the stroke. Every canvas / img
 * inside the marked element (or the element itself) is drawn in DOM order with its own CSS opacity and filter, so live
 * stroke layers show too. Mouse pointers don't get it (a cursor hides nothing). Installed once from main.tsx.
 */
const SIZE = 132; // loupe diameter (CSS px)
const ZOOM = 2;
let box: HTMLDivElement | null = null;
let cv: HTMLCanvasElement | null = null;
let active: { id: number; el: HTMLElement; x: number; y: number } | null = null;
let raf = 0;

function ensure() {
  if (box) return;
  box = document.createElement('div');
  box.className = 'loupe';
  cv = document.createElement('canvas');
  box.appendChild(cv);
  const dot = document.createElement('i');
  box.appendChild(dot);
}

function draw() {
  raf = 0;
  if (!active || !box || !cv) return;
  const { el, x, y } = active;
  // stay above full-screen layers and modal dialogs (top layer)
  const host = document.fullscreenElement ?? document.querySelector('dialog[open]') ?? document.body;
  if (box.parentElement !== host) host.appendChild(box);
  const dpr = window.devicePixelRatio || 1;
  const px = Math.round(SIZE * dpr);
  if (cv.width !== px) (cv.width = px), (cv.height = px);
  const ctx = cv.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, px, px);
  const r = SIZE / ZOOM / 2; // client px around the finger
  const k = px / (2 * r); // loupe px per client px
  // a bare painting layer (an ink canvas over the photo): draw its siblings too
  const root = el.querySelector('canvas, img') || !el.parentElement ? el : el.parentElement;
  const layers = [root, ...root.querySelectorAll<HTMLElement>('canvas, img, video')].filter((e) => e instanceof HTMLCanvasElement || e instanceof HTMLImageElement || e instanceof HTMLVideoElement) as (HTMLCanvasElement | HTMLImageElement | HTMLVideoElement)[];
  for (const l of layers) {
    const rc = l.getBoundingClientRect();
    if (!rc.width || !rc.height) continue;
    const iw = l instanceof HTMLCanvasElement ? l.width : l instanceof HTMLVideoElement ? l.videoWidth : l.naturalWidth;
    const ih = l instanceof HTMLCanvasElement ? l.height : l instanceof HTMLVideoElement ? l.videoHeight : l.naturalHeight;
    if (!iw || !ih) continue;
    const cs = getComputedStyle(l);
    if (cs.visibility === 'hidden' || cs.display === 'none' || l.closest('.loupe')) continue;
    ctx.save();
    ctx.globalAlpha = Number(cs.opacity) || 1;
    if (cs.filter && cs.filter !== 'none') ctx.filter = cs.filter.replace(/blur\(([\d.]+)px\)/g, (_, b) => `blur(${Number(b) * k}px)`);
    // the element's picture, placed where it is on screen, seen from the loupe: only the part the loupe shows is
    // drawn (a 28 MP layer drawn whole every frame costs the GPU, or a full upload when it is a CPU canvas)
    const dx = (rc.left - (x - r)) * k, dy = (rc.top - (y - r)) * k, dw = rc.width * k, dh = rc.height * k;
    const sx0 = Math.max(0, Math.floor((-dx / dw) * iw) - 2), sy0 = Math.max(0, Math.floor((-dy / dh) * ih) - 2);
    const sx1 = Math.min(iw, Math.ceil(((px - dx) / dw) * iw) + 2), sy1 = Math.min(ih, Math.ceil(((px - dy) / dh) * ih) + 2);
    if (sx1 > sx0 && sy1 > sy0)
      ctx.drawImage(l, sx0, sy0, sx1 - sx0, sy1 - sy0, dx + (sx0 / iw) * dw, dy + (sy0 / ih) * dh, ((sx1 - sx0) / iw) * dw, ((sy1 - sy0) / ih) * dh);
    ctx.restore();
  }
  // opposite top corner from the finger
  const left = x < window.innerWidth / 2;
  box.style.left = left ? '' : '12px';
  box.style.right = left ? '12px' : '';
}

const schedule = () => (raf ||= requestAnimationFrame(draw));

function hide() {
  active = null;
  box?.remove();
}

export function installLoupe() {
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (active && e.pointerId !== active.id) return hide(); // a second finger = a pinch, not painting
      if (e.pointerType === 'mouse') return;
      const el = (e.target as Element | null)?.closest?.('[data-loupe]') as HTMLElement | null;
      if (!el || el.dataset.loupe === 'off') return;
      ensure();
      active = { id: e.pointerId, el, x: e.clientX, y: e.clientY };
      schedule();
    },
    true,
  );
  window.addEventListener(
    'pointermove',
    (e) => {
      if (!active || e.pointerId !== active.id) return;
      active.x = e.clientX;
      active.y = e.clientY;
      schedule();
    },
    true,
  );
  for (const t of ['pointerup', 'pointercancel'] as const) window.addEventListener(t, (e) => active && e.pointerId === active.id && hide(), true);
}
