/**
 * "Seguimiento" (object tracking) — follows the object inside a box from one frame to the next, on the CPU.
 *
 * The classic "median flow" tracker (Kalal et al.), with OpenCV:
 *  1. corners inside the box (Shi-Tomasi), or a grid of points when the object is plain
 *  2. follow them into the next frame with pyramidal Lucas-Kanade optical flow, and back again: only the points that
 *     return home are trusted (forward-backward error)
 *  3. the box moves by their median shift and (optionally) grows / shrinks by the median change of their distances
 *  4. when too few points survive (a fast move, a blur, something passing in front), the object is looked for around
 *     its last place by template matching (the look it had when you drew the box, and its latest good look)
 *
 * Frames arrive already drawn small and grey (lib/tracker.ts). It goes forwards and backwards from the frame where
 * the box was drawn. Light enough for any computer or phone: a few ms per frame at 320 px.
 *
 * It runs inside the OpenCV worker (stabilize.worker.ts), so the app carries one copy of OpenCV.
 * In:  frames (w×h grey), the frame where the box was drawn, the box [cx, cy, bw, bh] (pixels)
 * Out: n × [cx, cy, bw, bh, confidence]
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const median = (a: number[]) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export interface Box {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

export function trackFrames(cv: Any, frames: ArrayBuffer[], w: number, h: number, anchor: number, start: Box, followScale: boolean, cancelled: () => boolean, progress: (p: number) => void) {
  const n = frames.length;
  const out = new Float32Array(n * 5);
  const mats: Any[] = frames.map((buf) => {
    const m = new cv.Mat(h, w, cv.CV_8UC1);
    m.data.set(new Uint8Array(buf));
    return m;
  });
  const win = new cv.Size(15, 15);
  const criteria = new cv.TermCriteria(3, 20, 0.03);
  const clampBox = (b: Box): Box => {
    const bw = Math.max(6, Math.min(w, b.w));
    const bh = Math.max(6, Math.min(h, b.h));
    return { cx: Math.max(0, Math.min(w, b.cx)), cy: Math.max(0, Math.min(h, b.cy)), w: bw, h: bh };
  };
  const rect = (b: Box, grow = 1) => {
    const bw = Math.max(4, Math.round(b.w * grow));
    const bh = Math.max(4, Math.round(b.h * grow));
    const x = Math.max(0, Math.min(w - bw, Math.round(b.cx - bw / 2)));
    const y = Math.max(0, Math.min(h - bh, Math.round(b.cy - bh / 2)));
    return new cv.Rect(x, y, Math.min(bw, w), Math.min(bh, h));
  };
  /** the object's look (a copy of the box's pixels) */
  const snapshot = (img: Any, b: Box) => img.roi(rect(b)).clone();
  /** look for a template around a place; returns the best box and how sure it is (0…1) */
  const search = (img: Any, tpl: Any, around: Box): { box: Box; score: number } | null => {
    const area = rect({ ...around, w: Math.max(around.w * 2.6, tpl.cols + 8), h: Math.max(around.h * 2.6, tpl.rows + 8) });
    if (area.width <= tpl.cols || area.height <= tpl.rows) return null;
    const roi = img.roi(area);
    const res = new cv.Mat();
    try {
      cv.matchTemplate(roi, tpl, res, cv.TM_CCOEFF_NORMED);
      const none = new cv.Mat();
      const mm = (cv as Any).minMaxLoc(res, none);
      none.delete();
      return { box: { cx: area.x + mm.maxLoc.x + tpl.cols / 2, cy: area.y + mm.maxLoc.y + tpl.rows / 2, w: around.w, h: around.h }, score: mm.maxVal };
    } finally {
      roi.delete();
      res.delete();
    }
  };

  /** one step: where is the object of `b` (in prev) in next? */
  const step = (prev: Any, next: Any, b: Box): { box: Box; conf: number } | null => {
    const r = rect(b, 0.9);
    const mask = cv.Mat.zeros(h, w, cv.CV_8UC1);
    mask.roi(r).setTo(new cv.Scalar(255));
    const pts = new cv.Mat();
    const nxt = new cv.Mat();
    const back = new cv.Mat();
    const st = new cv.Mat();
    const st2 = new cv.Mat();
    const err = new cv.Mat();
    const err2 = new cv.Mat();
    try {
      cv.goodFeaturesToTrack(prev, pts, 80, 0.01, 3, mask, 3, false, 0.04);
      // plain objects (a ball, a shirt): add a grid so there is always something to follow
      if (pts.rows < 12) {
        const grid: number[] = [];
        for (let gy = 1; gy <= 6; gy++) for (let gx = 1; gx <= 6; gx++) grid.push(r.x + (r.width * gx) / 7, r.y + (r.height * gy) / 7);
        const old = pts.rows ? Array.from(pts.data32F as Float32Array) : [];
        pts.delete();
        const all = cv.matFromArray((old.length + grid.length) / 2, 1, cv.CV_32FC2, [...old, ...grid]);
        return finishStep(all);
      }
      return finishStep(pts);
    } finally {
      [mask, nxt, back, st, st2, err, err2].forEach((m) => m.delete());
      if (!pts.isDeleted()) pts.delete();
    }

    function finishStep(p0: Any): { box: Box; conf: number } | null {
      try {
        const count = p0.rows;
        if (count < 3) return null;
        cv.calcOpticalFlowPyrLK(prev, next, p0, nxt, st, err, win, 3, criteria);
        cv.calcOpticalFlowPyrLK(next, prev, nxt, back, st2, err2, win, 3, criteria);
        const a = p0.data32F as Float32Array;
        const c = nxt.data32F as Float32Array;
        const bk = back.data32F as Float32Array;
        const s1 = st.data as Uint8Array;
        const s2 = st2.data as Uint8Array;
        const fb: number[] = [];
        for (let k = 0; k < count; k++) fb.push(s1[k] && s2[k] ? Math.hypot(bk[2 * k] - a[2 * k], bk[2 * k + 1] - a[2 * k + 1]) : Infinity);
        const fbMed = median(fb.filter(isFinite));
        const good: number[] = [];
        for (let k = 0; k < count; k++) if (fb[k] <= Math.max(1, fbMed) && fb[k] < 3) good.push(k);
        if (good.length < 4) return null;
        const dx = median(good.map((k) => c[2 * k] - a[2 * k]));
        const dy = median(good.map((k) => c[2 * k + 1] - a[2 * k + 1]));
        let s = 1;
        if (followScale && good.length >= 6) {
          const ratios: number[] = [];
          for (let i = 0; i < good.length; i++)
            for (let j = i + 1; j < good.length && ratios.length < 400; j++) {
              const p = good[i];
              const q = good[j];
              const d0 = Math.hypot(a[2 * p] - a[2 * q], a[2 * p + 1] - a[2 * q + 1]);
              if (d0 < 4) continue;
              ratios.push(Math.hypot(c[2 * p] - c[2 * q], c[2 * p + 1] - c[2 * q + 1]) / d0);
            }
          if (ratios.length) s = Math.max(0.9, Math.min(1.1, median(ratios)));
        }
        return { box: { cx: b.cx + dx, cy: b.cy + dy, w: b.w * s, h: b.h * s }, conf: Math.min(1, good.length / 12) };
      } finally {
        if (p0 !== pts) p0.delete();
      }
    }
  };

  const first = snapshot(mats[anchor], start);
  let done = 0;
  const total = Math.max(1, n - 1);
  const run = (dir: 1 | -1) => {
    let b = clampBox(start);
    let latest = first.clone();
    let lost = 0;
    for (let i = anchor + dir; i >= 0 && i < n; i += dir) {
      if (cancelled()) throw new Error('cancelled');
      const prev = mats[i - dir];
      const next = mats[i];
      let r = step(prev, next, b);
      // check the result against the object's own look; when the points failed, search for it
      if (!r || i % 6 === 0) {
        const guess = r?.box ?? b;
        const a = search(next, first, guess);
        const l = latest.cols && latest.rows ? search(next, latest, guess) : null;
        const best = a && l ? (a.score >= l.score ? a : l) : (a ?? l);
        if (!r && best && best.score > 0.55) r = { box: { ...best.box, w: b.w, h: b.h }, conf: best.score * 0.8 };
        else if (r && best && best.score > 0.8 && Math.hypot(best.box.cx - r.box.cx, best.box.cy - r.box.cy) < r.box.w * 0.5)
          r = { box: { ...r.box, cx: (r.box.cx + best.box.cx) / 2, cy: (r.box.cy + best.box.cy) / 2 }, conf: r.conf }; // pull back drift
      }
      if (r) {
        b = clampBox(r.box);
        lost = 0;
        if (r.conf > 0.7 && i % 10 === 0) {
          latest.delete();
          latest = snapshot(next, b);
        }
      } else lost++;
      out.set([b.cx, b.cy, b.w, b.h, r ? r.conf : 0], i * 5);
      done++;
      if (done % 8 === 0) progress(done / total);
      if (lost > 45) {
        // gone for a while (out of the picture): keep the last place for the rest
        for (let j = i + dir; j >= 0 && j < n; j += dir) out.set([b.cx, b.cy, b.w, b.h, 0], j * 5);
        done += Math.abs(n - 1 - i);
        break;
      }
    }
    latest.delete();
  };
  try {
    out.set([start.cx, start.cy, start.w, start.h, 1], anchor * 5);
    run(1);
    run(-1);
  } finally {
    first.delete();
    mats.forEach((m) => m.delete());
  }
  return out;
}
