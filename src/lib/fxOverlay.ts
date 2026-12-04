import type { EffectDef } from './effects';

/**
 * Camera / film decorations of some effects ("REC", VHS clock, date stamp, film strip, Polaroid…), drawn by code
 * on top of the clip's picture, in its own box (centred on 0,0, w × h). Same code for the preview, the export and the
 * gallery tiles. `t` = the clip's seconds (blinking dot, running clock), `k` = intensity 0..1 (opacity).
 */
type C2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const pad2 = (n: number) => String(Math.floor(n)).padStart(2, '0');

export function drawFxOverlay(ctx: C2D, kind: NonNullable<EffectDef['overlay']>, w: number, h: number, t: number, k: number) {
  const m = Math.min(w, h);
  const x0 = -w / 2;
  const y0 = -h / 2;
  ctx.save();
  ctx.globalAlpha = Math.max(0.15, k);
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  const font = (px: number, weight = 700, family = 'ui-monospace, Menlo, Consolas, monospace') => `${weight} ${Math.max(6, px)}px ${family}`;
  const shadow = () => {
    ctx.shadowColor = 'rgba(0,0,0,.55)';
    ctx.shadowBlur = m * 0.006;
  };
  switch (kind) {
    case 'rec': {
      const p = m * 0.06;
      const L = m * 0.07;
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = Math.max(1.5, m * 0.006);
      shadow();
      // corner brackets
      for (const [cx, cy, sx, sy] of [
        [x0 + p, y0 + p, 1, 1],
        [-x0 - p, y0 + p, -1, 1],
        [x0 + p, -y0 - p, 1, -1],
        [-x0 - p, -y0 - p, -1, -1],
      ]) {
        ctx.beginPath();
        ctx.moveTo(cx, cy + sy * L);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx + sx * L, cy);
        ctx.stroke();
      }
      const fs = m * 0.055;
      ctx.font = font(fs);
      ctx.textBaseline = 'middle';
      if (Math.floor(t * 1.6) % 2 === 0) {
        ctx.fillStyle = '#ff2d2d';
        ctx.beginPath();
        ctx.arc(x0 + p * 1.9, y0 + p * 1.9, fs * 0.32, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#fff';
      ctx.fillText('REC', x0 + p * 1.9 + fs * 0.6, y0 + p * 1.9);
      ctx.textAlign = 'right';
      ctx.fillText(`00:${pad2(t / 60)}:${pad2(t % 60)}`, -x0 - p * 1.9, y0 + p * 1.9);
      // battery
      const bw = fs * 1.4;
      const bh = fs * 0.7;
      const bx = -x0 - p * 1.9 - bw;
      const by = -y0 - p * 1.9 - bh;
      ctx.strokeRect(bx, by, bw, bh);
      ctx.fillStyle = '#fff';
      ctx.fillRect(bx + bw, by + bh * 0.3, bh * 0.2, bh * 0.4);
      ctx.fillRect(bx + bh * 0.15, by + bh * 0.15, (bw - bh * 0.3) * 0.7, bh * 0.7);
      ctx.textAlign = 'left';
      ctx.fillText('HD', x0 + p * 1.9, -y0 - p * 1.9 - bh / 2);
      break;
    }
    case 'vhs': {
      const fs = m * 0.065;
      ctx.font = font(fs, 700);
      ctx.fillStyle = '#fff';
      shadow();
      ctx.textBaseline = 'top';
      const p = m * 0.06;
      ctx.fillText('PLAY ▶', x0 + p, y0 + p);
      ctx.textAlign = 'right';
      ctx.fillText('SP', -x0 - p, y0 + p);
      ctx.textBaseline = 'bottom';
      ctx.textAlign = 'left';
      const s = 3 * 3600 + 20 * 60 + t;
      ctx.fillText(`PM ${pad2((s / 3600) % 12 || 12)}:${pad2((s / 60) % 60)}`, x0 + p, -y0 - p - fs * 1.15);
      ctx.fillText('OCT. 12 1996', x0 + p, -y0 - p);
      break;
    }
    case 'date': {
      const fs = m * 0.06;
      ctx.font = font(fs, 700);
      ctx.fillStyle = '#ff9a2e';
      ctx.shadowColor = 'rgba(255,120,0,.8)';
      ctx.shadowBlur = fs * 0.35;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      const d = new Date();
      ctx.fillText(`'${String(d.getFullYear()).slice(2)}  ${pad2(d.getMonth() + 1)}  ${pad2(d.getDate())}`, -x0 - m * 0.06, -y0 - m * 0.05);
      break;
    }
    case 'film':
    case 'super8': {
      // black strips with sprocket holes (both sides for a film strip, one side and rounded corners for Super 8)
      const sw = w * (kind === 'film' ? 0.085 : 0.07);
      ctx.fillStyle = '#0b0b0b';
      ctx.globalAlpha = 1;
      if (kind === 'film') {
        ctx.fillRect(x0, y0, sw, h);
        ctx.fillRect(-x0 - sw, y0, sw, h);
      } else {
        ctx.fillRect(x0, y0, sw, h);
        // rounded inner frame
        const r = m * 0.06;
        ctx.beginPath();
        ctx.rect(x0, y0, w, h);
        ctx.roundRect(x0 + sw + m * 0.01, y0 + m * 0.025, w - sw - m * 0.035, h - m * 0.05, r);
        ctx.fill('evenodd');
      }
      const hole = sw * 0.42;
      const gap = hole * 1.9;
      const off = kind === 'super8' ? (t * 18 * gap) % gap : 0;
      ctx.fillStyle = 'rgba(235,230,215,.9)';
      for (let y = y0 - gap + off; y < -y0; y += gap) {
        for (const xs of kind === 'film' ? [x0 + (sw - hole) / 2, -x0 - sw + (sw - hole) / 2] : [x0 + (sw - hole) / 2]) {
          ctx.beginPath();
          ctx.roundRect(xs, y + gap * 0.25, hole, hole * 0.75, hole * 0.15);
          ctx.fill();
        }
      }
      break;
    }
    case 'polaroid': {
      const side = m * 0.055;
      const bottom = m * 0.2;
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#f6f3ea';
      ctx.beginPath();
      ctx.rect(x0, y0, w, h);
      ctx.rect(x0 + side, y0 + side, w - side * 2, h - side - bottom);
      ctx.fill('evenodd');
      ctx.strokeStyle = 'rgba(0,0,0,.12)';
      ctx.lineWidth = Math.max(1, m * 0.002);
      ctx.strokeRect(x0 + side, y0 + side, w - side * 2, h - side - bottom);
      break;
    }
    case 'slide': {
      const b = m * 0.1;
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#d9d4c7';
      ctx.beginPath();
      ctx.rect(x0, y0, w, h);
      ctx.roundRect(x0 + b, y0 + b, w - b * 2, h - b * 2, m * 0.025);
      ctx.fill('evenodd');
      ctx.fillStyle = '#6b665c';
      ctx.font = font(m * 0.03, 600, 'system-ui, sans-serif');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('KODACOLOR · 1978', 0, -y0 - b / 2);
      break;
    }
    case 'camera': {
      // viewfinder: thirds, focus square, exposure scale
      ctx.strokeStyle = 'rgba(255,255,255,.75)';
      ctx.lineWidth = Math.max(1, m * 0.0025);
      ctx.beginPath();
      for (const f of [1 / 3, 2 / 3]) {
        ctx.moveTo(x0 + w * f, y0);
        ctx.lineTo(x0 + w * f, -y0);
        ctx.moveTo(x0, y0 + h * f);
        ctx.lineTo(-x0, y0 + h * f);
      }
      ctx.stroke();
      const s = m * 0.12;
      ctx.lineWidth = Math.max(1.5, m * 0.004);
      ctx.strokeStyle = Math.floor(t * 2) % 4 === 0 ? '#ffd23f' : '#fff';
      ctx.strokeRect(-s / 2, -s / 2, s, s);
      const fs = m * 0.04;
      ctx.font = font(fs, 600);
      ctx.fillStyle = '#fff';
      shadow();
      ctx.textBaseline = 'bottom';
      ctx.fillText('ISO 200   1/125   F2.8', x0 + m * 0.05, -y0 - m * 0.04);
      break;
    }
  }
  ctx.restore();
}
