import { relightRig } from './relight';
import type { RelightPreset } from '../types';

/** Small picture of each «Iluminación» preset: a drawn face lit with the preset's own lights (cached data URLs). */
const cache = new Map<string, string>();
const rgb = (c: number[], k = 1) => `rgb(${c.map((v) => Math.round(Math.max(0, Math.min(1, v * k)) * 255)).join(',')})`;

export function relightThumb(preset: RelightPreset | 'none', angle = -35): string {
  const key = `${preset}:${angle}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const W = 96, H = 60;
  const cv = document.createElement('canvas');
  cv.width = W * 2;
  cv.height = H * 2;
  const g = cv.getContext('2d')!;
  g.scale(2, 2);
  const rig = preset === 'none' ? null : relightRig({ on: true, preset, angle, strength: 100 });
  // Background (a plain wall), darkened and tinted like the preset does to the scene.
  const bgK = 1 - (rig?.dark ?? 0);
  const tint = rig ? rig.tint.map((t) => 1 + (t - 1) * rig.tintAmt) : [1, 1, 1];
  g.fillStyle = rgb([0.36 * tint[0], 0.38 * tint[1], 0.42 * tint[2]], bgK);
  g.fillRect(0, 0, W, H);
  const cx = W / 2, cy = H / 2 + 6;
  // Shoulders, hair, face.
  g.fillStyle = rgb([0.2, 0.24, 0.32], bgK);
  g.beginPath();
  g.ellipse(cx, H + 6, 30, 20, 0, Math.PI, 0);
  g.fill();
  const skin = [0.86 * tint[0], 0.68 * tint[1], 0.56 * tint[2]];
  g.fillStyle = rgb(skin, 1 - (rig?.dark ?? 0) * 0.5);
  g.beginPath();
  g.ellipse(cx, cy, 15, 19, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = rgb([0.18, 0.12, 0.09], bgK);
  g.beginPath();
  g.ellipse(cx, cy - 12, 16, 10, 0, Math.PI, 0);
  g.fill();
  // Lights: a soft glow on the side each one comes from (l = right, down, towards us), clipped to the face.
  if (rig) {
    g.save();
    g.beginPath();
    g.ellipse(cx, cy, 15, 19, 0, 0, Math.PI * 2);
    g.clip();
    g.globalCompositeOperation = 'lighter';
    for (const [l, c] of [[rig.l1, rig.c1], [rig.l2, rig.c2]] as const) {
      if (c[0] + c[1] + c[2] < 0.01) continue;
      const lx = cx + l[0] * 16, ly = cy + l[1] * 20;
      const gr = g.createRadialGradient(lx, ly, 0, lx, ly, 30);
      gr.addColorStop(0, rgb(c, 0.9));
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, W, H);
    }
    g.restore();
  }
  const url = cv.toDataURL('image/png');
  cache.set(key, url);
  return url;
}
