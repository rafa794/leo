import { MAIN_TRACK, useEditor } from '../store/editor';
import type { MediaClip, Transform } from '../types';
import { player } from './player';
import { exportImage } from './exporter';
import { replacePicture, sourceFrame } from './objectRemoval';
import type { Face } from './faceMesh';
import { pushPull, similarity } from './integrateMath';
import { newCanvas } from './canvas';
export { pushPull, similarity };

/**
 * «Integrar» (photo layers, like putting a head on another photo): no generative AI, three steps —
 *  1. Encajar: the face on the layer and the face under it (Face Landmarker, the same as Retrato) are matched by
 *     eyes, nose, mouth and chin → the layer is moved / turned / resized so they line up (a similarity transform).
 *  2. Color: the layer's skin gets the mean and contrast of the skin under it (per channel), so the light matches.
 *  3. Bordes + Fundir: the edge is feathered inwards, and the difference between the layer and the photo along that
 *     edge is spread smoothly inside (a cheap "seamless clone": normalised blur of the edge difference), so no seam.
 * The result is a new picture (one undo step); `integrateFrom` keeps the picture it started from, so changing a
 * slider redoes it from there.
 */
export interface IntegrateOptions {
  /** line the faces up (moves the layer) */
  align: boolean;
  /** 0…1 */
  color: number;
  edge: number;
  blend: number;
}
export const INTEGRATE_DEFAULTS: IntegrateOptions = { align: true, color: 1, edge: 0.45, blend: 0.8 };

type Vec = { x: number; y: number };
/** eyes (corners averaged), nose tip, mouth, chin */
const KEY: number[][] = [[33, 133], [362, 263], [1], [13, 14], [152]];
const keyPoints = (f: Face): Vec[] =>
  KEY.map((idx) => {
    let x = 0;
    let y = 0;
    for (const i of idx) {
      x += f.points[i * 2] / idx.length;
      y += f.points[i * 2 + 1] / idx.length;
    }
    return { x, y };
  });

const canvas = (w: number, h: number) => newCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
const largest = (fs: Face[]) => fs.slice().sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)[0];

export async function integrateLayer(clipId: string, o: IntegrateOptions, onProgress?: (p: number) => void, signal?: AbortSignal) {
  const s = useEditor.getState();
  const clip = s.clips.find((c) => c.id === clipId) as MediaClip | undefined;
  if (!clip || clip.trackId === MAIN_TRACK) throw new Error('Elige una foto que esté encima de otra');
  const fromId = clip.integrateFrom ?? clip.mediaId;
  const media = s.media.find((m) => m.id === fromId);
  const cur = s.media.find((m) => m.id === clip.mediaId);
  if (!media || !cur) throw new Error('No se encuentra la foto');
  // (Cancelar on the loader: stops at the next step, the photo untouched)
  const step = (p: number) => {
    signal?.throwIfAborted();
    onProgress?.(p);
  };

  // the layer as it was before any «Integrar», and what is under it (the tracks below), the project's size
  const L = await sourceFrame({ ...clip, mediaId: fromId }, media, s.time);
  step(0.1);
  const idx = s.tracks.findIndex((t) => t.id === clip.trackId);
  const below = new Set(s.tracks.slice(idx + 1).map((t) => t.id));
  const PW = s.settings.width;
  const PH = s.settings.height;
  const kb = Math.min(1, 2048 / Math.max(PW, PH));
  const BW = Math.round(PW * kb);
  const BH = Math.round(PH * kb);
  const blob = await exportImage(
    { clips: s.clips.filter((c) => below.has(c.trackId)), tracks: s.tracks, media: s.media, settings: { ...s.settings, frame: undefined, frameShape: undefined } },
    { width: BW, height: BH, time: s.time, format: 'png' },
  );
  const B = canvas(BW, BH);
  B.getContext('2d')!.drawImage(await createImageBitmap(blob), 0, 0);
  step(0.25);

  // where the layer is drawn: its size at scale 1, from the last drawn frame (preview pixels → B pixels)
  const view = document.querySelector<HTMLCanvasElement>('.canvas-wrap canvas');
  const hit = player.hits.find((h) => h.clipId === clipId);
  if (!view?.width || !hit) throw new Error('Pon la capa a la vista en el visor');
  const t = clip.transform;
  const f = BW / view.width;
  const w1 = (hit.w * f) / t.scale;
  const h1 = (hit.h * f) / t.scale;
  const fx = clip.flipX ? -1 : 1;
  const fy = clip.flipY ? -1 : 1;
  /** layer pixel → offset from the layer's centre at scale 1 (B pixels), flips included */
  const local = (v: Vec): Vec => ({ x: (v.x / L.width - 0.5) * w1 * fx, y: (v.y / L.height - 0.5) * h1 * fy });
  let place = { s: t.scale, ang: (t.rotation * Math.PI) / 180, c: { x: BW / 2 + t.x * BW, y: BH / 2 + t.y * BH } };

  // 1. Encajar
  const { detectFaces } = await import('./faceRetouch');
  const fl = largest(await detectFaces(L).catch(() => []));
  step(0.4);
  let fb: Face | undefined;
  if (fl) {
    const facesB = await detectFaces(B).catch(() => []);
    // the face under the layer's face right now
    const at = (v: Vec) => {
      const p = local(v);
      return { x: place.c.x + place.s * (p.x * Math.cos(place.ang) - p.y * Math.sin(place.ang)), y: place.c.y + place.s * (p.x * Math.sin(place.ang) + p.y * Math.cos(place.ang)) };
    };
    const lc = at({ x: fl.box.x + fl.box.w / 2, y: fl.box.y + fl.box.h / 2 });
    fb = facesB.sort((a, b) => Math.hypot(a.box.x + a.box.w / 2 - lc.x, a.box.y + a.box.h / 2 - lc.y) - Math.hypot(b.box.x + b.box.w / 2 - lc.x, b.box.y + b.box.h / 2 - lc.y))[0];
    if (o.align && fb) place = similarity(keyPoints(fl).map(local), keyPoints(fb));
  }
  // no faces to line up: still match the light and melt the edge (said in the status line)
  const aligned = o.align && !!(fl && fb);
  const note = o.align && !aligned ? (fl ? 'No encuentro una cara debajo de la capa: he igualado la luz y los bordes.' : 'No encuentro una cara en la capa: he igualado la luz y los bordes.') : null;
  step(0.55);

  // the photo under the layer, in the layer's own pixels (a working copy ≤ 1024 px)
  const k = Math.min(1, 1024 / Math.max(L.width, L.height));
  const WW = Math.round(L.width * k);
  const WH = Math.round(L.height * k);
  const toB = new DOMMatrix()
    .translate(place.c.x, place.c.y)
    .rotate((place.ang * 180) / Math.PI)
    .scale(place.s)
    .scale((w1 * fx) / L.width, (h1 * fy) / L.height)
    .translate(-L.width / 2, -L.height / 2)
    .scale(1 / k);
  const U = canvas(WW, WH);
  const ug = U.getContext('2d', { willReadFrequently: true })!;
  ug.setTransform(toB.inverse());
  ug.drawImage(B, 0, 0);
  const Lw = canvas(WW, WH);
  const lg = Lw.getContext('2d', { willReadFrequently: true })!;
  lg.drawImage(L, 0, 0, WW, WH);
  const ud = ug.getImageData(0, 0, WW, WH).data;
  const ld = lg.getImageData(0, 0, WW, WH).data;

  // 2. Color: mean / spread per channel of the skin (inner face box) on the layer vs under it
  const gain = [1, 1, 1];
  const off = [0, 0, 0];
  if (o.color > 0) {
    const box = fl ? { x: (fl.box.x + fl.box.w * 0.22) * k, y: (fl.box.y + fl.box.h * 0.3) * k, w: fl.box.w * 0.56 * k, h: fl.box.h * 0.5 * k } : { x: 0, y: 0, w: WW, h: WH };
    const st = [0, 1].map(() => [0, 1, 2].map(() => ({ s: 0, q: 0, n: 0 })));
    for (let y = Math.max(0, Math.floor(box.y)); y < Math.min(WH, box.y + box.h); y++)
      for (let x = Math.max(0, Math.floor(box.x)); x < Math.min(WW, box.x + box.w); x++) {
        const i = (y * WW + x) * 4;
        if (ld[i + 3] < 128 || ud[i + 3] < 128) continue;
        for (let c = 0; c < 3; c++) {
          st[0][c].s += ld[i + c];
          st[0][c].q += ld[i + c] * ld[i + c];
          st[0][c].n++;
          st[1][c].s += ud[i + c];
          st[1][c].q += ud[i + c] * ud[i + c];
          st[1][c].n++;
        }
      }
    for (let c = 0; c < 3; c++) {
      const a = st[0][c];
      const b = st[1][c];
      if (a.n < 50) continue;
      const ma = a.s / a.n;
      const mb = b.s / b.n;
      const sa = Math.sqrt(Math.max(1, a.q / a.n - ma * ma));
      const sb = Math.sqrt(Math.max(1, b.q / b.n - mb * mb));
      const g = Math.min(1.6, Math.max(0.6, sb / sa));
      gain[c] = 1 + (g - 1) * o.color;
      off[c] = ma + (mb - ma) * o.color - ma * gain[c]; // the mean goes to mb (all the way at color = 1)
    }
  }
  const tone = (v: number, c: number) => v * gain[c] + off[c];
  step(0.65);

  // 3a. Bordes: the alpha feathered inwards
  const diag = Math.hypot(WW, WH);
  const alpha = canvas(WW, WH);
  const ag = alpha.getContext('2d', { willReadFrequently: true })!;
  ag.drawImage(L, 0, 0, WW, WH);
  ag.globalCompositeOperation = 'source-in';
  ag.fillStyle = '#fff';
  ag.fillRect(0, 0, WW, WH);
  const soft = canvas(WW, WH);
  const sg = soft.getContext('2d', { willReadFrequently: true })!;
  const r = Math.max(1, diag * 0.035 * o.edge);
  sg.fillStyle = '#000';
  sg.fillRect(0, 0, WW, WH);
  sg.filter = `blur(${r}px)`;
  sg.drawImage(alpha, 0, 0);
  const sd = sg.getImageData(0, 0, WW, WH).data;

  // 3b. Fundir: the edge difference (photo − toned layer) spread inside. The difference is painted only on the edge
  // band (transparent elsewhere) and blurred: the browser blurs premultiplied colours, so reading it back gives the
  // band's values averaged by distance (a normalised blur ≈ a smooth membrane, the idea of a seamless clone)
  const band = Math.max(2, diag * 0.012);
  const edgeC = canvas(WW, WH);
  const eg = edgeC.getContext('2d', { willReadFrequently: true })!;
  eg.fillStyle = '#000';
  eg.fillRect(0, 0, WW, WH);
  eg.filter = `blur(${band}px)`;
  eg.drawImage(alpha, 0, 0);
  const ed = eg.getImageData(0, 0, WW, WH).data;
  // the edge difference, filled smoothly inside (push-pull: the classic membrane / seamless-clone approximation)
  let field: Float32Array | null = null;
  if (o.blend > 0) {
    const val = new Float32Array(WW * WH * 3);
    const wt = new Float32Array(WW * WH);
    for (let i = 0; i < WW * WH; i++) {
      const q = i * 4;
      if (!(ld[q + 3] > 200 && ud[q + 3] > 200 && ed[q] < 235)) continue;
      for (let c = 0; c < 3; c++) val[i * 3 + c] = ud[q + c] - tone(ld[q + c], c);
      wt[i] = 1;
    }
    field = pushPull(val, wt, WW, WH);
  }
  step(0.8);

  // the result at full size: tone + spread difference + feathered alpha
  const out = canvas(L.width, L.height);
  const og = out.getContext('2d', { willReadFrequently: true })!;
  og.drawImage(L, 0, 0);
  const img = og.getImageData(0, 0, L.width, L.height);
  const d = img.data;
  const OW = L.width;
  for (let y = 0; y < L.height; y++) {
    const sy = Math.min(WH - 1, Math.floor(y * k));
    for (let x = 0; x < OW; x++) {
      const i = (y * OW + x) * 4;
      if (d[i + 3] === 0) continue;
      const j = (sy * WW + Math.min(WW - 1, Math.floor(x * k))) * 4;
      let corr0 = 0;
      let corr1 = 0;
      let corr2 = 0;
      if (field) {
        const fi = (j / 4) * 3;
        const lim = 90;
        corr0 = Math.max(-lim, Math.min(lim, field[fi])) * o.blend;
        corr1 = Math.max(-lim, Math.min(lim, field[fi + 1])) * o.blend;
        corr2 = Math.max(-lim, Math.min(lim, field[fi + 2])) * o.blend;
      }
      d[i] = tone(d[i], 0) + corr0;
      d[i + 1] = tone(d[i + 1], 1) + corr1;
      d[i + 2] = tone(d[i + 2], 2) + corr2;
      if (o.edge > 0) {
        const a = sd[j] / 255; // blurred alpha: 1 deep inside, 0.5 on the edge
        d[i + 3] = Math.min(d[i + 3], Math.round(255 * Math.min(1, Math.max(0, (a - 0.5) * 2))));
      }
    }
  }
  og.putImageData(img, 0, 0);
  step(0.92);

  const patch: Partial<MediaClip> = { integrateFrom: fromId };
  if (aligned) {
    const nt: Transform = { ...t, x: (place.c.x - BW / 2) / BW, y: (place.c.y - BH / 2) / BH, scale: place.s, rotation: (place.ang * 180) / Math.PI };
    patch.transform = nt;
  }
  signal?.throwIfAborted();
  await replacePicture(clipId, cur, out, 'integrada', note ?? 'Integrado', true, patch);
  step(1);
}

