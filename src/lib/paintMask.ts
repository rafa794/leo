import { newCanvas } from './canvas';

/**
 * A painted mask for the photo tools that work on the viewer (Pincel de ajustes, Cambiar color): its alpha is the
 * strength, its colour is the tint shown over the photo (the canvas itself sits on screen, so showing what is painted
 * costs nothing). Every stroke / fill is one step: ↶ ↷ (and the phone's back button) go through them one by one. A
 * step keeps only the rectangle it changed (before + after), so 40 steps on a 1400 px mask stay small.
 */

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
interface Patch {
  x: number;
  y: number;
  before: HTMLCanvasElement;
  after: HTMLCanvasElement;
}
const MAX_STEPS = 40;

const union = (a: Rect | null, b: Rect): Rect => (a ? { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) } : { ...b });

function crop(src: HTMLCanvasElement, r: Rect) {
  const c = newCanvas(r.x1 - r.x0, r.y1 - r.y0);
  c.getContext('2d')!.drawImage(src, r.x0, r.y0, c.width, c.height, 0, 0, c.width, c.height);
  return c;
}

export class PaintMask {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  private done: Patch[] = [];
  private undone: Patch[] = [];
  private snap: HTMLCanvasElement | null = null;
  private box: Rect | null = null;
  private dirty: Rect | null = null;
  /** bumps on every change (React keys / redraws) */
  v = 0;

  constructor(
    readonly w: number,
    readonly h: number,
    /** the tint, "r,g,b" */
    readonly rgb = '255,59,107',
  ) {
    this.canvas = newCanvas(w, h);
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;
  }

  private clamp(r: Rect): Rect {
    return { x0: Math.max(0, Math.floor(r.x0)), y0: Math.max(0, Math.floor(r.y0)), x1: Math.min(this.w, Math.ceil(r.x1)), y1: Math.min(this.h, Math.ceil(r.y1)) };
  }
  private touch(r: Rect) {
    const c = this.clamp(r);
    if (c.x1 <= c.x0 || c.y1 <= c.y0) return;
    this.box = union(this.box, c);
    this.dirty = union(this.dirty, c);
    this.v++;
  }

  /** A stroke starts: what is there now is kept to make its step. */
  begin() {
    this.snap = crop(this.canvas, { x0: 0, y0: 0, x1: this.w, y1: this.h });
    this.box = null;
  }

  /** One dab: `r` radius in mask px, `hard` 0…1, `erase` takes paint away. */
  stamp(x: number, y: number, r: number, hard: number, erase: boolean) {
    const ctx = this.ctx;
    ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const h = Math.min(0.98, Math.max(0, hard));
    g.addColorStop(0, `rgba(${this.rgb},0.9)`);
    g.addColorStop(h, `rgba(${this.rgb},0.9)`);
    g.addColorStop(1, `rgba(${this.rgb},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    this.touch({ x0: x - r - 1, y0: y - r - 1, x1: x + r + 1, y1: y + r + 1 });
  }

  /** Dabs from a to b, close enough to look like a line. */
  line(a: { x: number; y: number }, b: { x: number; y: number }, r: number, hard: number, erase: boolean) {
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / Math.max(1, r * 0.25)));
    for (let i = 1; i <= n; i++) this.stamp(a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n, r, hard, erase);
  }

  /** The stroke ends: it becomes one step (false = it changed nothing). */
  end() {
    const snap = this.snap, box = this.box;
    this.snap = null;
    this.box = null;
    if (!snap || !box) return false;
    this.done.push({ x: box.x0, y: box.y0, before: crop(snap, box), after: crop(this.canvas, box) });
    if (this.done.length > MAX_STEPS) this.done.shift();
    this.undone = [];
    return true;
  }

  /** A second finger landed mid-stroke (a pinch): the stroke is taken away, no step. */
  cancel() {
    const snap = this.snap, box = this.box;
    this.snap = null;
    this.box = null;
    if (!snap || !box) return;
    this.ctx.clearRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
    this.ctx.drawImage(snap, box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0, box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
    this.touch(box);
  }

  /** A whole change made in one go (a fill, «borrar todo»): `fn` draws on the mask and says what it touched. */
  change(fn: (ctx: CanvasRenderingContext2D) => Rect | null) {
    this.begin();
    const r = fn(this.ctx);
    this.touch(r ?? { x0: 0, y0: 0, x1: this.w, y1: this.h });
    return this.end();
  }

  /** The last step is made again differently (e.g. the same tap with another «Rango»): still one step. */
  redoLast(fn: (ctx: CanvasRenderingContext2D) => Rect | null) {
    const p = this.done.pop();
    if (p) this.put(p, p.before);
    return this.change(fn);
  }

  private put(p: Patch, c: HTMLCanvasElement) {
    this.ctx.globalCompositeOperation = 'source-over';
    this.ctx.clearRect(p.x, p.y, c.width, c.height);
    this.ctx.drawImage(c, p.x, p.y);
    this.touch({ x0: p.x, y0: p.y, x1: p.x + c.width, y1: p.y + c.height });
    this.box = null;
  }

  get canUndo() {
    return this.done.length > 0;
  }
  get canRedo() {
    return this.undone.length > 0;
  }
  undo() {
    const p = this.done.pop();
    if (!p) return;
    this.put(p, p.before);
    this.undone.push(p);
  }
  redo() {
    const p = this.undone.pop();
    if (!p) return;
    this.put(p, p.after);
    this.done.push(p);
  }

  /** The part changed since the last call (to redraw only that), or null. */
  takeDirty() {
    const d = this.dirty;
    this.dirty = null;
    return d;
  }
  markAll() {
    this.dirty = { x0: 0, y0: 0, x1: this.w, y1: this.h };
    this.v++;
  }

  /** Shows the tint for a moment (a tap selected something). */
  flash(ms = 700) {
    this.canvas.classList.add('flash');
    clearTimeout(this.ft);
    this.ft = setTimeout(() => this.canvas.classList.remove('flash'), ms);
  }
  private ft: ReturnType<typeof setTimeout> | undefined;

  /** Nothing painted at all (after strokes and their erasing). */
  empty() {
    const d = this.ctx.getImageData(0, 0, this.w, this.h).data;
    for (let i = 3; i < d.length; i += 4) if (d[i]) return false;
    return true;
  }
}
