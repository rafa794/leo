import type { OrtSession } from './ortSession';

/**
 * EfficientTAM-Ti 512 (Apache-2.0) on ONNX Runtime: tap an object in one picture, get its mask in the next ones. The
 * same tracker as the Android one (android/app/src/main/cpp/etam.h): memory = first picture + the last two, pointers =
 * the first + the last three; repeated while there are fewer.
 */
export const ETAM_S = 512;
export const ETAM_L = 128;
export const ETAM_PARTS = ['image_encoder', 'prompt_encoder', 'memory_attention', 'mask_decoder', 'memory_encoder'] as const;
export type EtamSessions = Record<(typeof ETAM_PARTS)[number], OrtSession>;

/** what the tracker remembers of a picture (pos never changes: it only depends on the place) */
export type EtamMem = { v: Float32Array; p: Float32Array };
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];
const T = 1024, M = 64;

/** 64×32×32 → 1024×64 */
function turn(a: Float32Array) {
  const o = new Float32Array(T * M);
  for (let c = 0; c < M; c++) for (let i = 0; i < T; i++) o[i * M + c] = a[c * T + i];
  return o;
}

export class EtamTrack {
  private mem: EtamMem[] = [];
  private pos: Float32Array | null = null;
  private empty: { sparse: Float32Array; dense: Float32Array; dims: number[] } | null = null;
  private s: EtamSessions;
  private tpos: Float32Array;

  /** tpos = maskmem_tpos_enc.npy's 7 × 64 numbers */
  constructor(s: EtamSessions, tpos: Float32Array) {
    this.s = s;
    this.tpos = tpos;
  }

  private async run(part: keyof EtamSessions, feeds: Record<string, [Float32Array | Int32Array, number[]]>) {
    const s = this.s[part];
    const f: Parameters<OrtSession['run']>[0] = {};
    for (const [k, [d, dims]] of Object.entries(feeds)) f[k] = d instanceof Int32Array ? new s.Tensor('int32', d, dims) : new s.Tensor('float32', d, dims);
    const r = await s.run(f);
    return s.outputNames.map((n) => ({ d: r[n].data as Float32Array, dims: r[n].dims as number[] }));
  }

  private async prompt(point: [number, number] | null) {
    const [a, b] = await this.run('prompt_encoder', {
      point_coords: [new Float32Array(point ? [point[0] * ETAM_S, point[1] * ETAM_S, 0, 0] : [0, 0, 0, 0]), [1, 2, 2]],
      point_labels: [new Int32Array([point ? 1 : -1, -1]), [1, 2]],
      mask_input: [new Float32Array(T * 16), [1, 1, 128, 128]],
      has_mask: [new Float32Array(1), [1]],
    });
    return { sparse: a.d, dense: b.d, dims: a.dims };
  }

  /**
   * The next picture. rgba: 512×512 (squashed). point: 0…1, only for the first one; part: only the
   * tapped part of the thing, not all of it. → 128×128 logits, score > 0 = the
   * object is seen, mem = what is remembered of it (for `between`).
   */
  async step(rgba: Uint8ClampedArray, point: [number, number] | null, part = false) {
    const m = this.mem;
    if (!point && !m.length) throw new Error('etam: no first picture');
    const back = (n: number) => Array.from({ length: n }, (_, i) => m[m.length - n + i] ?? m[0]);
    const r = await this.look(rgba, point, point ? [] : [m[0], ...back(2)], point ? [] : [m[0], ...back(3)], part);
    const [v, q] = await this.run('memory_encoder', { pix_feat: [r.f.d, r.f.dims], masks: [point ? r.big.map((x) => (x > 0 ? 20 : -20)) : r.big, [1, 1, ETAM_S, ETAM_S]] });
    this.pos ??= turn(q.d);
    const mem = { v: turn(v.d), p: r.p };
    if (point) this.mem = [mem];
    else {
      m.push(mem);
      if (m.length > 4) m.splice(1, 1);
    }
    return { mask: r.mask, score: r.score, mem };
  }

  /** Forget all but the first picture (backwards from the tap after going forwards). */
  rewind() {
    this.mem = this.mem.slice(0, 1);
  }

  /** A picture between two already done ones (nothing is remembered of it). */
  async between(rgba: Uint8ClampedArray, first: EtamMem, a: EtamMem, b: EtamMem) {
    const { mask, score } = await this.look(rgba, null, [first, a, b], [first, a, a, b]);
    return { mask, score };
  }

  private async look(rgba: Uint8ClampedArray, point: [number, number] | null, ms: EtamMem[], ps: EtamMem[], part = false) {
    const N = ETAM_S * ETAM_S;
    const x = new Float32Array(3 * N);
    for (let c = 0; c < 3; c++) {
      const s = 1 / (255 * STD[c]), k = MEAN[c] / STD[c];
      for (let i = 0, j = c, o = c * N; i < N; i++, j += 4) x[o + i] = rgba[j] * s - k;
    }
    const [f, p] = await this.run('image_encoder', { image: [x, [1, 3, ETAM_S, ETAM_S]] });
    let g = f;
    if (!point) {
      const sm = new Float32Array(3 * T * M), sp = new Float32Array(3 * T * M), op = new Float32Array(16 * M);
      ms.forEach((m, i) => {
        sm.set(m.v, i * T * M);
        const tp = [6, 1, 0][i] * M;
        for (let k = 0, o = i * T * M; k < T * M; k++) sp[o + k] = this.pos![k] + this.tpos[tp + (k % M)];
      });
      ps.forEach((q, i) => op.set(q.p, i * 4 * M));
      [g] = await this.run('memory_attention', {
        curr: [f.d, f.dims], curr_pos: [p.d, p.dims],
        spatial_memory: [sm, [3 * T, 1, M]], spatial_memory_pos: [sp, [3 * T, 1, M]], obj_ptr: [op, [16, 1, M]],
      });
    }
    const pr = point ? await this.prompt(point) : (this.empty ??= await this.prompt(null));
    const [hi, iou, , sc, ptr] = await this.run('mask_decoder', { image_embeddings: [g.d, [1, 256, 32, 32]], sparse_prompt_embeddings: [pr.sparse, pr.dims], dense_prompt_embeddings: [pr.dense, [1, 256, 32, 32]] });
    const score = sc.d[0];
    let k = 0;
    // the tapped picture: the 3 masks are the whole thing, a small part, a bigger part (a tap on a dog's harness scored the
    // harness best): the whole, unless a part is nearly sure and the whole isn't (a plain thing: its whole is half the
    // background); later ones: the best (as etam.h)
    if (!point) {
      for (let i = 1; i < 3; i++) if (iou.d[i] > iou.d[k]) k = i;
    } else {
      const p = iou.d[2] > iou.d[1] ? 2 : 1;
      if (part || (iou.d[p] > 0.85 && iou.d[p] - iou.d[0] > 0.25)) k = p;
    }
    const big = score > 0 ? hi.d.slice(k * N, (k + 1) * N) : new Float32Array(N).fill(-10);
    // the masks are 128×128 made bigger: average the middle of each 4×4 back
    const L = ETAM_L, mask = new Float32Array(L * L);
    for (let y = 0; y < L; y++)
      for (let q = 0; q < L; q++) {
        const o = (y * 4 + 1) * ETAM_S + q * 4 + 1;
        mask[y * L + q] = (big[o] + big[o + 1] + big[o + ETAM_S] + big[o + ETAM_S + 1]) / 4;
      }
    return { f, big, mask, score, p: ptr.d.slice(k * 256, (k + 1) * 256) };
  }
}
