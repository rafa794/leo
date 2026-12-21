import { faceFrame, type Face } from "./faceMesh";
import type { RetouchParams } from "./faceRetouch";
import { onToolRelease } from "./toolMemory";
import { dropLightGL, lightGL, captureLight, type Map1, type LightInputs } from "./portraitLightGL";

/** Luz's shader inputs for a W × H frame from `still` (the native picture runs the shader itself). null = no Luz / not possible. */
const shape = document.createElement("canvas");
export function lightInputs(W: number, H: number, faces: readonly Face[], p: RetouchParams, hair: Hair | null, person: Hair | null, still: HTMLCanvasElement): LightInputs | null {
  if (!hasLight(p)) return null;
  // (applyLight only reads the canvas' size: an empty one of that size)
  if (shape.width !== W) shape.width = W;
  if (shape.height !== H) shape.height = H;
  let got: LightInputs | null = null;
  captureLight((L) => (got = L), () => void applyLight(shape, faces, p, hair, person, still));
  return got;
}

/**
 * "Luz IA" of the portrait tools (like phone editors): Flash lights the faces from the front, Contraluz lifts the
 * dark subject of a backlit photo, Brillo del pelo gives the hair a natural shine (hair map from the on-device
 * selfie segmenter). Plain canvas maths on the CPU; the picture is changed in place.
 */
export interface Hair {
  data: Float32Array;
  w: number;
  h: number;
}
export const hasLight = (p: RetouchParams) =>
  (p.flash ?? 0) > 0 || (p.backlight ?? 0) > 0 || (p.hairGlow ?? 0) > 0;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * Luz (portrait relighting, plain maths): «Luz de cara» = a studio key light — each face treated as a rounded shape
 * lit from the front, a little from above-left (diffuse falloff, opened shadows, a soft warm sheen), the rest a touch
 * darker; «Contraluz» = fixes a backlit portrait: the PERSON (selfie segmenter map) brought to a good exposure by its
 * area's light (local, so details keep contrast), a burnt sky / window recovered a little, and a soft rim of light
 * round the silhouette; «Brillo del pelo» = natural shine on any hair colour (a little local contrast, lighter crests, no dyeing).
 */
/** The face weights of the last preview size (diff, spec, face mask, near-face per pixel); see applyLight. */
/** The person map softened (Contraluz's rim), kept for the same map. */
let softCache: { person: Hair; blur: Float32Array } | null = null;
let weights: {
  faces: readonly Face[];
  w: number;
  h: number;
  d: Float32Array;
}[] = []; // the 2 sizes in use (drag / rest)
/**
 * The picture's lightness at a coarse scale, blurred. `still`: the photo the picture comes from, which doesn't change while a
 * slider moves: read from it once (reading the GPU's picture back on every frame stopped the page on phones).
 */
const coarse = new WeakMap<HTMLCanvasElement, Map<string, Map1>>();
function coarseLight(canvas: HTMLCanvasElement, sw: number, sh: number, blur: string, still?: HTMLCanvasElement): Map1 {
  const key = `${sw}x${sh}|${blur}`;
  const hit = still && coarse.get(still)?.get(key);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = sw;
  c.height = sh;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.imageSmoothingQuality = "high";
  g.filter = `blur(${blur})`;
  g.drawImage(still ?? canvas, 0, 0, sw, sh);
  const d = g.getImageData(0, 0, sw, sh).data;
  const data = new Float32Array(sw * sh);
  for (let i = 0; i < data.length; i++) data[i] = (0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]) / 255;
  c.width = c.height = 0;
  const m = { data, w: sw, h: sh };
  if (still) {
    let all = coarse.get(still);
    if (!all) coarse.set(still, (all = new Map()));
    all.set(key, m);
  }
  return m;
}

/** Forgets them (a closed tool: up to 2 × 16 MB). */
function forgetLightWeights() {
  weights = [];
  softCache = null;
  dropLightGL();
}

export function applyLight(
  canvas: HTMLCanvasElement,
  faces: readonly Face[],
  p: RetouchParams,
  hair: Hair | null,
  person: Hair | null = null,
  still?: HTMLCanvasElement,
) {
  const flash = Math.max(0, Math.min(1, p.flash ?? 0));
  const back = Math.max(0, Math.min(1, p.backlight ?? 0));
  const glow = Math.max(0, Math.min(1, p.hairGlow ?? 0));
  if (!flash && !back && !(glow && hair)) return canvas;
  const W = canvas.width;
  const H = canvas.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  // faces in this canvas' pixels (they were found on a picture that may have another size), with their own axes:
  // «Luz de cara» treats each face as a rounded shape lit from the front and a little from above
  const fs = faces.map((f) => {
    const kx = W / f.width;
    const ky = H / f.height;
    const fr = faceFrame(f);
    return {
      cx: (f.box.x + f.box.w / 2) * kx,
      cy: (f.box.y + f.box.h / 2) * ky,
      r: Math.max(f.box.w * kx, f.box.h * ky),
      ox: fr.center.x * kx,
      oy: (fr.center.y + fr.down.y * fr.h * 0.05) * ky,
      rx: fr.w * 0.56 * kx,
      ry: fr.h * 0.62 * ky,
      right: fr.right,
      down: fr.down,
    };
  });
  // key light: front, a little from above and from the left (unit vector in the face's axes: right, down, towards us)
  const Lv = [-0.32, -0.42, 0.85];
  /** how a point of the face is lit: diffuse (0…1), a soft specular sheen, and how much it is face at all */
  const shapeAt = (x: number, y: number) => {
    let best = { diff: 0, spec: 0, m: 0 };
    for (const f of fs) {
      const dx = x - f.ox,
        dy = y - f.oy;
      const u = (dx * f.right.x + dy * f.right.y) / f.rx,
        v = (dx * f.down.x + dy * f.down.y) / f.ry;
      const r2 = u * u + v * v;
      if (r2 > 1.3) continue;
      const nz = Math.sqrt(Math.max(0.05, 1 - Math.min(1, r2)));
      const nl = Math.hypot(u, v, nz);
      const dot = Math.max(0, (u * Lv[0] + v * Lv[1] + nz * Lv[2]) / nl);
      const m = 1 - smooth(0.82, 1.12, Math.sqrt(r2));
      if (m > best.m) best = { diff: dot, spec: Math.pow(dot, 12), m };
    }
    return best;
  };
  const near = (x: number, y: number, k: number) => {
    let m = 0;
    for (const f of fs) {
      const dd = Math.hypot(x - f.cx, (y - f.cy) * 0.85) / (f.r * k);
      m = Math.max(m, 1 - smooth(0.35, 1, dd));
    }
    return m;
  };
  const at = (mk: Hair | null, x: number, y: number) => {
    if (!mk) return 0;
    const i = Math.min(mk.w - 1, Math.floor((x / W) * mk.w));
    const j = Math.min(mk.h - 1, Math.floor((y / H) * mk.h));
    return mk.data[j * mk.w + i];
  };
  // the picture's light, blurred (≈ the size of a lock of hair): what each strand is compared with for the gloss
  let meanAt = (_x: number, _y: number) => 0;
  let meanMap: Map1 | null = null,
    lowMap: Map1 | null = null,
    softMap: Map1 | null = null;
  if (glow && hair) {
    const sw = Math.max(4, Math.round(W / 24));
    const sh = Math.max(4, Math.round(H / 24));
    meanMap = coarseLight(canvas, sw, sh, '1px', still);
    const lum = meanMap.data;
    meanAt = (x, y) => {
      const fx = Math.min(sw - 1.001, Math.max(0, (x / W) * sw - 0.5));
      const fy = Math.min(sh - 1.001, Math.max(0, (y / H) * sh - 0.5));
      const ix = Math.floor(fx);
      const iy = Math.floor(fy);
      const ax = fx - ix;
      const ay = fy - iy;
      const i = iy * sw + ix;
      return (
        (lum[i] * (1 - ax) + lum[i + 1] * ax) * (1 - ay) +
        (lum[i + sw] * (1 - ax) + lum[i + sw + 1] * ax) * ay
      );
    };
  }
  // «Contraluz»: the picture's light at a coarse scale (each area's exposure) and the person's map softened (its edge)
  let lowAt = (_x: number, _y: number) => 0.5;
  let softPerson = (_x: number, _y: number) => 0;
  if (back) {
    const sw = Math.max(8, Math.round(W / 14)),
      sh = Math.max(8, Math.round(H / 14));
    lowMap = coarseLight(canvas, sw, sh, '1.5px', still);
    const lum = lowMap.data;
    lowAt = (x, y) => {
      const fx = Math.min(sw - 1.001, Math.max(0, (x / W) * sw - 0.5)),
        fy = Math.min(sh - 1.001, Math.max(0, (y / H) * sh - 0.5));
      const ix = Math.floor(fx),
        iy = Math.floor(fy),
        ax = fx - ix,
        ay = fy - iy,
        i = iy * sw + ix;
      return (
        (lum[i] * (1 - ax) + lum[i + 1] * ax) * (1 - ay) +
        (lum[i + sw] * (1 - ax) + lum[i + sw + 1] * ax) * ay
      );
    };
    if (person) {
      const { w: pw, h: ph } = person;
      const cachedSoft = softCache?.person === person ? softCache.blur : null;
      const blur = cachedSoft ?? new Float32Array(person.data);
      const r = Math.max(1, Math.round(Math.max(pw, ph) / 70));
      const tmp = cachedSoft ? null : new Float32Array(blur.length);
      if (tmp) {
        for (let j = 0; j < ph; j++)
          for (let i = 0; i < pw; i++) {
            let s2 = 0,
              n = 0;
            for (let k = -r; k <= r; k++) {
              const ii = i + k;
              if (ii >= 0 && ii < pw) ((s2 += blur[j * pw + ii]), n++);
            }
            tmp[j * pw + i] = s2 / n;
          }
        for (let j = 0; j < ph; j++)
          for (let i = 0; i < pw; i++) {
            let s2 = 0,
              n = 0;
            for (let k = -r; k <= r; k++) {
              const jj = j + k;
              if (jj >= 0 && jj < ph) ((s2 += tmp[jj * pw + i]), n++);
            }
            blur[j * pw + i] = s2 / n;
          }
        softCache = { person, blur };
      }
      softMap = { data: blur, w: pw, h: ph };
      softPerson = (x, y) =>
        blur[
          Math.min(ph - 1, Math.floor((y / H) * ph)) * pw +
            Math.min(pw - 1, Math.floor((x / W) * pw))
        ];
    }
  }
  // the GPU when it can (the preview while a slider moves); the CPU loop below is the reference and the fallback
  if (
    lightGL(canvas, {
      flash,
      back,
      glow,
      faces: fs,
      hair: glow ? hair : null,
      person: back ? person : null,
      softPerson: softMap,
      low: lowMap,
      mean: meanMap,
    })
  )
    return canvas;
  const step = W * H > 4e6 ? 2 : 1; // face weights on a coarser grid for big photos (smooth anyway)
  let sh0 = { diff: 0, spec: 0, m: 0 };
  let wFace = 0;
  // the face weights only depend on the faces and the size, not on the sliders: worked out once and kept while a
  // Luz slider moves (they were ~80 % of each frame: 4 redraws/s on a Galaxy S22). Preview sizes only.
  let fw: Float32Array | null = null;
  const cached = { diff: 0, spec: 0, m: 0 };
  if (fs.length && W * H <= 4e6) {
    const hit = weights.find(
      (e) => e.faces === faces && e.w === W && e.h === H,
    );
    if (hit) fw = hit.d;
    else {
      fw = new Float32Array(W * H * 4);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const s0 = shapeAt(x, y),
            o = (y * W + x) * 4;
          fw[o] = s0.diff;
          fw[o + 1] = s0.spec;
          fw[o + 2] = s0.m;
          fw[o + 3] = near(x, y, 1.5);
        }
      weights = [
        { faces, w: W, h: H, d: fw },
        ...weights.filter((e) => e.faces === faces),
      ].slice(0, 2);
    }
  }
  // in strips of rows: a whole 28 MP photo read at once was 113 MB more while Retrato saved (phones ran out of memory)
  const BAND = 256;
  for (let y0 = 0; y0 < H; y0 += BAND) {
    const bh = Math.min(BAND, H - y0);
    const img = ctx.getImageData(0, y0, W, bh);
    const d = img.data;
    for (let y = y0; y < y0 + bh; y++) {
      for (let x = 0; x < W; x++) {
        if (fw) {
          const o = (y * W + x) * 4;
          wFace = fw[o + 3];
          if (flash)
            ((cached.diff = fw[o]),
              (cached.spec = fw[o + 1]),
              (cached.m = fw[o + 2]),
              (sh0 = cached));
        } else if (x % step === 0) {
          wFace = fs.length ? near(x, y, 1.5) : 0;
          if (flash && fs.length) sh0 = shapeAt(x, y);
        }
        const q = ((y - y0) * W + x) * 4;
        let r = d[q] / 255;
        let g = d[q + 1] / 255;
        let b = d[q + 2] / 255;
        const l = 0.3 * r + 0.59 * g + 0.11 * b;
        if (back) {
          const who = person
            ? smooth(0.2, 0.8, at(person, x, y))
            : Math.max(wFace, 0.35);
          // 1) the person comes up to a good exposure as a whole (its area's light, not each pixel: details keep their
          //    contrast instead of going flat and grey)
          const low = Math.max(0.03, lowAt(x, y));
          const want = low + (0.5 - low) * 0.6 * back;
          // capped: black clothes / hair stay dark, they don't turn grey
          let gain =
            1 +
            (Math.max(1, Math.min(2.1, want / low)) - 1) *
              who *
              smooth(0.02, 0.12, low);
          // 2) a burnt sky / window behind gets a little detail back
          if (who < 0.5 && l > 0.7)
            gain *= 1 - 0.18 * back * smooth(0.7, 1, l) * (1 - who * 2);
          // on the lightness (colours stay), bright parts rolled off
          const e = l * gain;
          const ratio =
            (e > 0.85 ? 0.85 + (1 - Math.exp(-(e - 0.85) * 6)) * 0.15 : e) /
            Math.max(1e-4, l);
          r = Math.min(1, r * ratio);
          g = Math.min(1, g * ratio);
          b = Math.min(1, b * ratio);
          // 3) rim light: the light from behind wraps the edge of the silhouette
          if (person) {
            const edge = Math.max(0, at(person, x, y) - softPerson(x, y)) * 2.2;
            const rim = Math.min(1, edge) * 0.45 * back;
            r += (1 - r) * rim;
            g += (0.97 - g) * rim;
            b += (0.9 - b) * rim;
          }
        }
        if (flash && fs.length) {
          // a studio key light on each face: shadows on the lit side open up, the light falls off around the shape,
          // a soft warm sheen on forehead / nose / cheekbones; the rest of the photo a touch darker so the face leads
          const { diff, spec, m } = sh0;
          const k = flash * m;
          const lift = 1 / (1 + 0.9 * k * (0.35 + 0.65 * diff)); // gamma: opens shadows without washing out
          const gain =
            (1 + 0.22 * k * diff) *
            (1 - 0.1 * flash * (1 - Math.max(m, wFace)));
          const sheen = 0.18 * k * spec * smooth(0.2, 0.5, l);
          // on the lightness only (the skin keeps its colour: no pink, no grey), bright parts rolled off gently
          const e = Math.pow(Math.max(1e-4, l), lift) * gain;
          const lt =
            (e > 0.84 ? 0.84 + (1 - Math.exp(-(e - 0.84) * 6)) * 0.16 : e) +
            (1 - e) * sheen;
          const ratio = lt / Math.max(1e-4, l);
          r *= ratio;
          g *= ratio;
          b *= ratio;
          const mx = Math.max(r, g, b);
          if (mx > 1) {
            // past white: towards white instead of clipping one channel (that is what turned foreheads pink)
            const t = Math.min(1, (mx - 1) / mx);
            r = r / mx + (1 - r / mx) * t;
            g = g / mx + (1 - g / mx) * t;
            b = b / mx + (1 - b / mx) * t;
          }
          r += 0.008 * k * diff;
          b -= 0.006 * k * diff;
        }
        if (glow && hair) {
          const h = at(hair, x, y);
          if (h > 0.12) {
            // natural shine on ANY hair colour: a little more contrast between the strands (relative to the hair
            // around, so black hair shines too) and a soft, slightly lighter sheen on the crests — no white, no dyeing
            const k = glow * smooth(0.12, 0.6, h);
            const ll = 0.3 * r + 0.59 * g + 0.11 * b;
            const mean = meanAt(x, y);
            const detail = ll - mean;
            const want = Math.max(
              0,
              mean + detail * (1 + 0.55 * k) + Math.max(0, detail) * 0.6 * k,
            );
            const f = ll > 0.002 ? Math.min(1.6, want / ll) : 1;
            r *= f;
            g *= f;
            b *= f;
            r = Math.min(1, r);
            g = Math.min(1, g);
            b = Math.min(1, b);
          }
        }
        d[q] = r * 255;
        d[q + 1] = g * 255;
        d[q + 2] = b * 255;
      }
    }
    ctx.putImageData(img, 0, y0);
  }
  return canvas;
}

onToolRelease(forgetLightWeights);
