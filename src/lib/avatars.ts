import { newCanvas } from './canvas';
import { decodeMouth, mouthAt, Viseme, type MouthFrame } from './lipSync';

/**
 * «Avatar que habla»: Leo's own 2D characters (drawn here with canvas 2D, no pictures, no AI) that move their lips to a
 * voice. The body and the head are drawn once per look and cached; every frame only moves the head a little and draws
 * the eyes and the mouth (a few paths), so it costs next to nothing on phones. Everything is a function of the clip's
 * own time (blinks and idle movement too), so the preview, scrubbing and the export show exactly the same frame.
 */

export type AvatarExpr = 'neutral' | 'happy' | 'surprised' | 'angry' | 'sad' | 'wink';
export type AvatarBg = 'none' | 'circle' | 'card';
export interface AvatarSpec {
  char: string;
  skin?: string;
  hair?: string;
  clothes?: string;
  acc?: string;
  bg?: AvatarBg;
  bgColor?: string;
  expr?: AvatarExpr;
  /** mouth track (lib/lipSync.ts, base64, LIP_FPS frames per second of the clip) */
  mouth?: string;
  /** the audio / video clip the voice came from */
  audioClipId?: string;
  /** what the voice says, when it was typed: gives each syllable its real mouth shape */
  text?: string;
}

type Ctx = CanvasRenderingContext2D;
interface Colors {
  skin: string;
  hair: string;
  clothes: string;
}
interface Char {
  id: string;
  name: string;
  group: 'Personas' | 'Animales' | 'Mascotas';
  skin: string;
  hair: string;
  clothes: string;
  eyes: { y: number; dx: number; style: 'human' | 'dot' | 'led' | 'cyclops' };
  mouth: { y: number; w: number };
  /** behind the head (long hair, ears…) */
  back?: (c: Ctx, p: Colors) => void;
  head: (c: Ctx, p: Colors) => void;
  /** over the eyes and mouth (bangs…) */
  front?: (c: Ctx, p: Colors) => void;
  noBrows?: boolean;
  defaultAcc?: string;
}

export const AV_SIZE = 640;
const S = AV_SIZE / 512; // everything is drawn in a 512 × 512 space
const HX = 256;
const HY = 220;
const PIVOT_Y = 345;

/* ---------- colour helpers ---------- */
function shade(hex: string, k: number) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v: number) => Math.round(k >= 0 ? v + (255 - v) * k : v * (1 + k));
  return `rgb(${f((n >> 16) & 255)},${f((n >> 8) & 255)},${f(n & 255)})`;
}
const ell = (c: Ctx, x: number, y: number, rx: number, ry: number, fill: string, rot = 0) => {
  c.beginPath();
  c.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2);
  c.fillStyle = fill;
  c.fill();
};
const poly = (c: Ctx, pts: number[], fill: string) => {
  c.beginPath();
  c.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
  c.closePath();
  c.fillStyle = fill;
  c.fill();
};
const rrect = (c: Ctx, x: number, y: number, w: number, h: number, r: number, fill: string) => {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fillStyle = fill;
  c.fill();
};

/* ---------- shared parts ---------- */
const face = (c: Ctx, p: Colors) => {
  ell(c, HX - 104, HY + 10, 16, 22, shade(p.skin, -0.08)); // ears
  ell(c, HX + 104, HY + 10, 16, 22, shade(p.skin, -0.08));
  ell(c, HX, HY, 104, 118, p.skin);
  ell(c, HX - 58, HY + 48, 16, 10, 'rgba(255,120,120,0.22)'); // cheeks
  ell(c, HX + 58, HY + 48, 16, 10, 'rgba(255,120,120,0.22)');
  c.beginPath(); // nose
  c.moveTo(HX - 4, HY + 18);
  c.quadraticCurveTo(HX - 10, HY + 38, HX + 2, HY + 40);
  c.strokeStyle = shade(p.skin, -0.25);
  c.lineWidth = 4;
  c.lineCap = 'round';
  c.stroke();
};
const muzzle = (c: Ctx, color: string, nose: string, y = HY + 48) => {
  ell(c, HX, y, 50, 36, color);
  ell(c, HX, y - 18, 14, 10, nose);
};

const CHARS: Char[] = [
  {
    id: 'ana',
    name: 'Ana',
    group: 'Personas',
    skin: '#f1c9a5',
    hair: '#5a3825',
    clothes: '#e4572e',
    eyes: { y: HY - 6, dx: 40, style: 'human' },
    mouth: { y: HY + 66, w: 46 },
    back: (c, p) => rrect(c, HX - 128, HY - 120, 256, 290, 110, p.hair),
    head: face,
    front: (c, p) => {
      c.beginPath();
      c.moveTo(HX - 112, HY - 10);
      c.bezierCurveTo(HX - 120, HY - 150, HX + 120, HY - 160, HX + 112, HY - 20);
      c.bezierCurveTo(HX + 60, HY - 70, HX - 10, HY - 60, HX - 40, HY - 100);
      c.bezierCurveTo(HX - 60, HY - 50, HX - 90, HY - 40, HX - 112, HY - 10);
      c.fillStyle = p.hair;
      c.fill();
    },
  },
  {
    id: 'leo',
    name: 'Leo',
    group: 'Personas',
    skin: '#e0ac69',
    hair: '#2b1d14',
    clothes: '#2f6fde',
    eyes: { y: HY - 6, dx: 40, style: 'human' },
    mouth: { y: HY + 66, w: 46 },
    head: face,
    front: (c, p) => {
      c.beginPath();
      c.moveTo(HX - 108, HY - 20);
      c.bezierCurveTo(HX - 120, HY - 140, HX + 100, HY - 160, HX + 110, HY - 30);
      c.bezierCurveTo(HX + 80, HY - 80, HX + 20, HY - 90, HX - 20, HY - 80);
      c.bezierCurveTo(HX - 60, HY - 72, HX - 96, HY - 60, HX - 108, HY - 20);
      c.fillStyle = p.hair;
      c.fill();
    },
  },
  {
    id: 'sofia',
    name: 'Sofía',
    group: 'Personas',
    skin: '#8d5524',
    hair: '#1b1210',
    clothes: '#f2b134',
    eyes: { y: HY - 6, dx: 40, style: 'human' },
    mouth: { y: HY + 66, w: 46 },
    back: (c, p) => {
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        ell(c, HX + Math.cos(a) * 118, HY - 30 + Math.sin(a) * 110, 52, 52, p.hair);
      }
      ell(c, HX, HY - 30, 130, 120, p.hair);
    },
    head: face,
    front: (c, p) => {
      for (let i = 0; i < 7; i++) ell(c, HX - 90 + i * 30, HY - 100 + Math.abs(i - 3) * 8, 26, 22, p.hair);
    },
  },
  {
    id: 'mateo',
    name: 'Mateo',
    group: 'Personas',
    skin: '#c68642',
    hair: '#3a2a20',
    clothes: '#3a9d5d',
    eyes: { y: HY - 10, dx: 40, style: 'human' },
    mouth: { y: HY + 62, w: 44 },
    head: (c, p) => {
      face(c, p);
      // beard around the jaw (the mouth is drawn on top of it)
      c.beginPath();
      c.moveTo(HX - 102, HY + 10);
      c.bezierCurveTo(HX - 100, HY + 140, HX + 100, HY + 140, HX + 102, HY + 10);
      c.bezierCurveTo(HX + 80, HY + 60, HX + 40, HY + 40, HX, HY + 44);
      c.bezierCurveTo(HX - 40, HY + 40, HX - 80, HY + 60, HX - 102, HY + 10);
      c.fillStyle = p.hair;
      c.fill();
    },
    front: (c, p) => {
      c.beginPath();
      c.moveTo(HX - 104, HY - 40);
      c.bezierCurveTo(HX - 100, HY - 140, HX + 100, HY - 140, HX + 104, HY - 40);
      c.bezierCurveTo(HX + 70, HY - 90, HX - 70, HY - 90, HX - 104, HY - 40);
      c.fillStyle = p.hair;
      c.fill();
    },
  },
  {
    id: 'abuela',
    name: 'Carmen',
    group: 'Personas',
    skin: '#f6d5bd',
    hair: '#c9c9cf',
    clothes: '#9b5de5',
    eyes: { y: HY - 4, dx: 40, style: 'human' },
    mouth: { y: HY + 66, w: 44 },
    defaultAcc: 'gafas',
    back: (c, p) => ell(c, HX, HY - 130, 50, 42, p.hair),
    head: face,
    front: (c, p) => {
      c.beginPath();
      c.moveTo(HX - 110, HY);
      c.bezierCurveTo(HX - 120, HY - 150, HX + 120, HY - 150, HX + 110, HY);
      c.bezierCurveTo(HX + 90, HY - 70, HX - 90, HY - 70, HX - 110, HY);
      c.fillStyle = p.hair;
      c.fill();
    },
  },
  {
    id: 'nina',
    name: 'Lucía',
    group: 'Personas',
    skin: '#f9d7c0',
    hair: '#d9822b',
    clothes: '#ef476f',
    eyes: { y: HY, dx: 40, style: 'human' },
    mouth: { y: HY + 66, w: 42 },
    back: (c, p) => {
      ell(c, HX - 135, HY + 20, 34, 60, p.hair, 0.3);
      ell(c, HX + 135, HY + 20, 34, 60, p.hair, -0.3);
    },
    head: face,
    front: (c, p) => {
      c.beginPath();
      c.moveTo(HX - 108, HY - 10);
      c.bezierCurveTo(HX - 120, HY - 150, HX + 120, HY - 150, HX + 108, HY - 10);
      c.lineTo(HX + 80, HY - 60);
      c.lineTo(HX + 40, HY - 50);
      c.lineTo(HX, HY - 64);
      c.lineTo(HX - 40, HY - 50);
      c.lineTo(HX - 80, HY - 60);
      c.closePath();
      c.fillStyle = p.hair;
      c.fill();
    },
  },
  {
    id: 'gato',
    name: 'Gato',
    group: 'Animales',
    skin: '#9aa0a8',
    hair: '#5e636b',
    clothes: '#06aed5',
    eyes: { y: HY - 10, dx: 44, style: 'dot' },
    mouth: { y: HY + 74, w: 34 },
    noBrows: true,
    back: (c, p) => {
      poly(c, [HX - 110, HY - 30, HX - 96, HY - 150, HX - 30, HY - 100], p.skin);
      poly(c, [HX + 110, HY - 30, HX + 96, HY - 150, HX + 30, HY - 100], p.skin);
      poly(c, [HX - 96, HY - 50, HX - 90, HY - 125, HX - 50, HY - 95], '#f4a6b7');
      poly(c, [HX + 96, HY - 50, HX + 90, HY - 125, HX + 50, HY - 95], '#f4a6b7');
    },
    head: (c, p) => {
      ell(c, HX, HY + 6, 118, 108, p.skin);
      for (const dy of [-80, -60]) {
        c.fillStyle = p.hair;
        c.fillRect(HX - 6, HY + dy, 12, 14);
      }
      muzzle(c, '#f2f2f2', '#f08aa0');
      c.strokeStyle = '#555';
      c.lineWidth = 2.5;
      for (const s of [-1, 1])
        for (const dy of [-6, 6]) {
          c.beginPath();
          c.moveTo(HX + s * 50, HY + 44 + dy);
          c.lineTo(HX + s * 120, HY + 38 + dy * 2.2);
          c.stroke();
        }
    },
  },
  {
    id: 'perro',
    name: 'Perro',
    group: 'Animales',
    skin: '#d9a066',
    hair: '#7a4a24',
    clothes: '#e63946',
    eyes: { y: HY - 14, dx: 42, style: 'dot' },
    mouth: { y: HY + 76, w: 36 },
    noBrows: true,
    head: (c, p) => {
      ell(c, HX, HY + 4, 110, 112, p.skin);
      ell(c, HX + 46, HY - 30, 30, 26, shade(p.skin, 0.35)); // patch
      muzzle(c, shade(p.skin, 0.45), '#2b2b2b', HY + 52);
    },
    front: (c, p) => {
      ell(c, HX - 112, HY - 10, 34, 78, p.hair, 0.25);
      ell(c, HX + 112, HY - 10, 34, 78, p.hair, -0.25);
    },
  },
  {
    id: 'zorro',
    name: 'Zorro',
    group: 'Animales',
    skin: '#e8772e',
    hair: '#3b2416',
    clothes: '#4361ee',
    eyes: { y: HY - 8, dx: 44, style: 'dot' },
    mouth: { y: HY + 76, w: 32 },
    noBrows: true,
    back: (c, p) => {
      poly(c, [HX - 108, HY - 20, HX - 110, HY - 170, HX - 30, HY - 100], p.skin);
      poly(c, [HX + 108, HY - 20, HX + 110, HY - 170, HX + 30, HY - 100], p.skin);
      poly(c, [HX - 100, HY - 50, HX - 102, HY - 145, HX - 52, HY - 100], p.hair);
      poly(c, [HX + 100, HY - 50, HX + 102, HY - 145, HX + 52, HY - 100], p.hair);
    },
    head: (c, p) => {
      ell(c, HX, HY + 4, 114, 106, p.skin);
      poly(c, [HX - 112, HY + 10, HX, HY + 110, HX + 112, HY + 10, HX + 40, HY + 30, HX, HY + 20, HX - 40, HY + 30], '#fff4ea');
      ell(c, HX, HY + 32, 13, 10, '#2b2b2b');
    },
  },
  {
    id: 'panda',
    name: 'Panda',
    group: 'Animales',
    skin: '#f7f7f5',
    hair: '#26262b',
    clothes: '#2a9d8f',
    eyes: { y: HY - 4, dx: 46, style: 'dot' },
    mouth: { y: HY + 70, w: 34 },
    noBrows: true,
    back: (c, p) => {
      ell(c, HX - 92, HY - 92, 36, 36, p.hair);
      ell(c, HX + 92, HY - 92, 36, 36, p.hair);
    },
    head: (c, p) => {
      ell(c, HX, HY + 6, 118, 110, p.skin);
      ell(c, HX - 46, HY - 2, 30, 36, p.hair, 0.5);
      ell(c, HX + 46, HY - 2, 30, 36, p.hair, -0.5);
      ell(c, HX, HY + 40, 16, 11, p.hair);
    },
  },
  {
    id: 'robot',
    name: 'Robot',
    group: 'Mascotas',
    skin: '#aeb8c4',
    hair: '#ff5d73',
    clothes: '#5c677d',
    eyes: { y: HY - 10, dx: 44, style: 'led' },
    mouth: { y: HY + 56, w: 70 },
    noBrows: true,
    back: (c, p) => {
      c.fillStyle = shade(p.skin, -0.3);
      c.fillRect(HX - 4, HY - 160, 8, 50);
      ell(c, HX, HY - 162, 14, 14, p.hair);
      rrect(c, HX - 136, HY - 20, 26, 60, 10, shade(p.skin, -0.2));
      rrect(c, HX + 110, HY - 20, 26, 60, 10, shade(p.skin, -0.2));
    },
    head: (c, p) => {
      rrect(c, HX - 118, HY - 112, 236, 214, 48, p.skin);
      rrect(c, HX - 96, HY - 84, 192, 160, 32, '#17202b');
    },
  },
  {
    id: 'monstruo',
    name: 'Monstruo',
    group: 'Mascotas',
    skin: '#7bc950',
    hair: '#f3e9d2',
    clothes: '#8338ec',
    eyes: { y: HY - 30, dx: 0, style: 'cyclops' },
    mouth: { y: HY + 50, w: 74 },
    noBrows: true,
    back: (c, p) => {
      poly(c, [HX - 80, HY - 80, HX - 110, HY - 170, HX - 40, HY - 110], p.hair);
      poly(c, [HX + 80, HY - 80, HX + 110, HY - 170, HX + 40, HY - 110], p.hair);
    },
    head: (c, p) => {
      c.beginPath();
      c.moveTo(HX - 120, HY + 110);
      c.bezierCurveTo(HX - 150, HY - 150, HX + 150, HY - 150, HX + 120, HY + 110);
      c.closePath();
      c.fillStyle = p.skin;
      c.fill();
      for (const [x, y, r] of [[-70, 60, 10], [80, 30, 8], [60, -70, 6]]) ell(c, HX + x, HY + y, r, r, shade(p.skin, -0.18));
    },
  },
];
export const AVATAR_CHARS = CHARS.map(({ id, name, group, skin, hair, clothes }) => ({ id, name, group, skin, hair, clothes }));
const charById = (id: string) => CHARS.find((c) => c.id === id) ?? CHARS[0];

export const AVATAR_ACCS: [string, string][] = [
  ['', 'Nada'],
  ['gafas', 'Gafas'],
  ['sol', 'Gafas de sol'],
  ['gorra', 'Gorra'],
  ['sombrero', 'Sombrero'],
  ['lazo', 'Lazo'],
  ['cascos', 'Auriculares'],
  ['corona', 'Corona'],
];
export const AVATAR_EXPRS: [AvatarExpr, string][] = [
  ['neutral', 'Normal'],
  ['happy', 'Contento'],
  ['surprised', 'Sorprendido'],
  ['angry', 'Enfadado'],
  ['sad', 'Triste'],
  ['wink', 'Guiño'],
];
export const AVATAR_BGS: [AvatarBg, string][] = [
  ['none', 'Sin fondo'],
  ['circle', 'Círculo'],
  ['card', 'Tarjeta'],
];
export const SKIN_TONES = ['#f9d7c0', '#f1c9a5', '#e0ac69', '#c68642', '#8d5524', '#5c3a21'];
export const HAIR_COLORS = ['#1b1210', '#5a3825', '#d9a441', '#b5482a', '#c9c9cf', '#3d5afe', '#ff6fb5'];

/** The accessory the user picked, or the character's own one when they didn't pick any yet. */
const accOf = (s: AvatarSpec, ch: Char) => (s.acc === undefined ? (ch.defaultAcc ?? '') : s.acc);

function accessory(c: Ctx, id: string, ch: Char, p: Colors) {
  const ey = ch.eyes.y;
  const dx = ch.eyes.dx || 40;
  if (id === 'gafas' || id === 'sol') {
    c.lineWidth = 6;
    c.strokeStyle = '#222';
    for (const s of [-1, 1]) {
      c.beginPath();
      c.ellipse(HX + s * dx, ey, 28, 24, 0, 0, Math.PI * 2);
      if (id === 'sol') {
        c.fillStyle = 'rgba(20,20,30,0.92)';
        c.fill();
      }
      c.stroke();
    }
    c.beginPath();
    c.moveTo(HX - dx + 28, ey);
    c.quadraticCurveTo(HX, ey - 10, HX + dx - 28, ey);
    c.stroke();
  } else if (id === 'gorra') {
    c.beginPath();
    c.moveTo(HX - 112, HY - 50);
    c.bezierCurveTo(HX - 110, HY - 175, HX + 110, HY - 175, HX + 112, HY - 50);
    c.closePath();
    c.fillStyle = p.clothes;
    c.fill();
    ell(c, HX + 60, HY - 52, 96, 18, shade(p.clothes, -0.25), -0.05);
    ell(c, HX, HY - 150, 10, 7, shade(p.clothes, -0.3));
  } else if (id === 'sombrero') {
    ell(c, HX, HY - 92, 160, 30, '#6b4f3a');
    rrect(c, HX - 86, HY - 190, 172, 104, 30, '#7d5c43');
    c.fillStyle = '#c44536';
    c.fillRect(HX - 86, HY - 112, 172, 18);
  } else if (id === 'lazo') {
    poly(c, [HX + 60, HY - 110, HX + 120, HY - 150, HX + 118, HY - 80], '#ff4d8d');
    poly(c, [HX + 60, HY - 110, HX + 10, HY - 155, HX + 8, HY - 82], '#ff4d8d');
    ell(c, HX + 62, HY - 112, 14, 14, '#e0336f');
  } else if (id === 'cascos') {
    c.lineWidth = 16;
    c.strokeStyle = '#2d2d34';
    c.beginPath();
    c.arc(HX, HY - 10, 124, Math.PI * 1.05, Math.PI * 1.95);
    c.stroke();
    rrect(c, HX - 146, HY - 40, 40, 82, 18, '#2d2d34');
    rrect(c, HX + 106, HY - 40, 40, 82, 18, '#2d2d34');
    rrect(c, HX - 140, HY - 30, 18, 62, 8, p.clothes);
    rrect(c, HX + 122, HY - 30, 18, 62, 8, p.clothes);
  } else if (id === 'corona') {
    poly(c, [HX - 70, HY - 110, HX - 80, HY - 180, HX - 40, HY - 140, HX, HY - 195, HX + 40, HY - 140, HX + 80, HY - 180, HX + 70, HY - 110], '#ffc93c');
    for (const x of [-40, 0, 40]) ell(c, HX + x, HY - 124, 8, 8, '#e63946');
  }
}

/* ---------- face, every frame ---------- */

/** 0 = open … 1 = closed: a blink every 2–5 s, at moments fixed by the time (preview = export). */
export function blinkAt(t: number, seed: number) {
  const W = 3.4;
  const i = Math.floor(t / W);
  const h = Math.abs(Math.sin((i + 1) * 12.9898 + seed * 78.233) * 43758.5453) % 1;
  const dt = t - (i * W + 0.3 + h * 2.6);
  return dt >= 0 && dt < 0.18 ? 1 - Math.abs(dt - 0.09) / 0.09 : 0;
}

interface MouthShape {
  w: number;
  h: number;
  teeth: number;
  round: number;
}
const SHAPES: Record<number, (o: number) => MouthShape> = {
  [Viseme.Rest]: () => ({ w: 1, h: 0, teeth: 0, round: 0 }),
  [Viseme.A]: (o) => ({ w: 0.95, h: 0.15 + 0.85 * o, teeth: 0.5, round: 0.2 }),
  [Viseme.E]: (o) => ({ w: 1.15, h: 0.1 + 0.45 * o, teeth: 0.9, round: 0 }),
  [Viseme.O]: (o) => ({ w: 0.6, h: 0.25 + 0.7 * o, teeth: 0.1, round: 1 }),
  [Viseme.U]: (o) => ({ w: 0.42, h: 0.18 + 0.35 * o, teeth: 0, round: 1 }),
  [Viseme.S]: (o) => ({ w: 1.05, h: 0.16 + 0.15 * o, teeth: 1, round: 0 }),
};
const mix = (a: MouthShape, b: MouthShape, k: number): MouthShape => ({
  w: a.w + (b.w - a.w) * k,
  h: a.h + (b.h - a.h) * k,
  teeth: a.teeth + (b.teeth - a.teeth) * k,
  round: a.round + (b.round - a.round) * k,
});

function mouth(c: Ctx, ch: Char, p: Colors, expr: AvatarExpr, m: MouthFrame) {
  // a frame without lip-sync data yet (preview before the voice is analysed, out of range…) = mouth at rest
  const shape = (v: number) => (SHAPES[v] ?? SHAPES[Viseme.Rest])(Number.isFinite(m.open) ? m.open : 0);
  const sh = mix(shape(m.a), shape(m.b), Number.isFinite(m.k) ? m.k : 0);
  if (expr === 'surprised' && sh.h < 0.2) Object.assign(sh, { w: 0.5, h: 0.35, round: 1, teeth: 0 });
  const smile = expr === 'happy' ? 1 : expr === 'sad' || expr === 'angry' ? -0.8 : expr === 'wink' ? 0.7 : 0.3;
  const x = HX;
  const y = ch.mouth.y;
  const w = (ch.mouth.w * sh.w) / 2;
  const h = sh.h * ch.mouth.w * 0.9;
  if (ch.eyes.style === 'led') {
    // robot: an equaliser of light
    for (let i = 0; i < 7; i++) {
      const lvl = Math.max(0.12, sh.h * (1 - Math.abs(i - 3) / 4.5) + (i % 2) * sh.teeth * 0.15);
      rrect(c, x - 52 + i * 15, y - lvl * 22, 10, Math.max(4, lvl * 44), 4, '#5ef1ff');
    }
    return;
  }
  const lip = ch.group === 'Personas' ? shade(p.skin, -0.35) : '#3a2a2a';
  c.lineCap = 'round';
  c.lineJoin = 'round';
  if (h < 3) {
    c.beginPath();
    c.moveTo(x - w, y - smile * 6);
    c.quadraticCurveTo(x, y + smile * 12, x + w, y - smile * 6);
    c.strokeStyle = lip;
    c.lineWidth = 5;
    c.stroke();
    return;
  }
  const cy = y - smile * 2;
  c.save();
  c.beginPath();
  if (sh.round > 0.5) c.ellipse(x, cy + h / 2 - 2, w, h / 2 + 2, 0, 0, Math.PI * 2);
  else {
    c.moveTo(x - w, cy - smile * 5);
    c.quadraticCurveTo(x, cy - h * 0.25 + smile * 3, x + w, cy - smile * 5);
    c.quadraticCurveTo(x + w * 0.9, cy + h, x, cy + h);
    c.quadraticCurveTo(x - w * 0.9, cy + h, x - w, cy - smile * 5);
  }
  c.closePath();
  c.fillStyle = '#4a1d24';
  c.fill();
  c.clip();
  if (sh.teeth > 0.05) {
    c.fillStyle = '#ffffff';
    c.fillRect(x - w, cy - h, w * 2, h * 0.25 + sh.teeth * Math.min(10, h * 0.25) + 4);
    if (ch.id === 'monstruo') for (let i = -2; i <= 2; i++) poly(c, [x + i * 22 - 8, cy - 6, x + i * 22 + 8, cy - 6, x + i * 22, cy + 10], '#ffffff');
  }
  if (h > 16) ell(c, x, cy + h, w * 0.6, h * 0.35, '#e46a7b');
  c.restore();
  c.beginPath();
  if (sh.round > 0.5) c.ellipse(x, cy + h / 2 - 2, w, h / 2 + 2, 0, 0, Math.PI * 2);
  else {
    c.moveTo(x - w, cy - smile * 5);
    c.quadraticCurveTo(x, cy - h * 0.25 + smile * 3, x + w, cy - smile * 5);
    c.quadraticCurveTo(x + w * 0.9, cy + h, x, cy + h);
    c.quadraticCurveTo(x - w * 0.9, cy + h, x - w, cy - smile * 5);
    c.closePath();
  }
  c.strokeStyle = lip;
  c.lineWidth = 4;
  c.stroke();
}

function eyes(c: Ctx, ch: Char, expr: AvatarExpr, blink: number, look: number) {
  const { y, dx, style } = ch.eyes;
  const big = expr === 'surprised' ? 1.25 : expr === 'angry' ? 0.9 : 1;
  const one = (x: number, closed: number) => {
    if (style === 'led') {
      const h = 26 * big * (1 - closed);
      return rrect(c, x - 20, y - Math.max(4, h) / 2, 40, Math.max(4, h), 8, '#5ef1ff');
    }
    const cyclops = style === 'cyclops';
    const rx = (cyclops ? 44 : style === 'dot' ? 12 : 16) * big;
    const ry = (cyclops ? 40 : style === 'dot' ? 14 : 18) * big * (expr === 'happy' ? 0.85 : 1);
    if (closed > 0.85 || (expr === 'happy' && style === 'dot' && closed > 0.4)) {
      c.beginPath();
      c.moveTo(x - rx, y);
      c.quadraticCurveTo(x, y + (expr === 'happy' ? -ry : ry * 0.6), x + rx, y);
      c.strokeStyle = '#2a2020';
      c.lineWidth = 5;
      c.lineCap = 'round';
      return c.stroke();
    }
    const k = 1 - closed;
    if (style === 'dot') {
      ell(c, x + look, y, rx, ry * k, '#1f1a1a');
      return ell(c, x + look + 4, y - 5 * k, 4, 4 * k, '#ffffff');
    }
    ell(c, x, y, rx, ry * k, '#ffffff');
    const ir = cyclops ? 22 : 10;
    ell(c, x + look, y + 2 * k, ir * big, ir * big * k, cyclops ? '#3f8efc' : '#3b2a20');
    ell(c, x + look, y + 2 * k, ir * 0.48 * big, ir * 0.48 * big * k, '#111');
    ell(c, x + look + ir * 0.35, y - ir * 0.3 * k, ir * 0.25, ir * 0.25 * k, '#fff');
    c.beginPath();
    c.ellipse(x, y, rx, ry * k, 0, 0, Math.PI * 2);
    c.strokeStyle = 'rgba(40,25,20,0.55)';
    c.lineWidth = 2.5;
    c.stroke();
  };
  if (style === 'cyclops') return one(HX, blink);
  one(HX - dx, blink);
  one(HX + dx, expr === 'wink' ? 1 : blink);
}

function brows(c: Ctx, ch: Char, p: Colors, expr: AvatarExpr, lift: number) {
  if (ch.noBrows) return;
  const { y, dx } = ch.eyes;
  const by = y - 30 - lift - (expr === 'surprised' ? 12 : 0);
  const tilt = expr === 'angry' ? 9 : expr === 'sad' ? -8 : 0;
  c.strokeStyle = ch.id === 'abuela' ? '#8f8f96' : shade(p.hair, -0.1);
  c.lineWidth = 7;
  c.lineCap = 'round';
  for (const s of [-1, 1]) {
    c.beginPath();
    c.moveTo(HX + s * (dx - 18), by + tilt);
    c.quadraticCurveTo(HX + s * dx, by - 6, HX + s * (dx + 18), by - tilt * 0.4);
    c.stroke();
  }
}

/* ---------- body / head caches ---------- */

interface Layers {
  bg: HTMLCanvasElement | null;
  back: HTMLCanvasElement;
  head: HTMLCanvasElement;
  front: HTMLCanvasElement;
}
const layerCache = new Map<string, Layers>();
const colorsOf = (s: AvatarSpec, ch: Char): Colors => ({ skin: s.skin ?? ch.skin, hair: s.hair ?? ch.hair, clothes: s.clothes ?? ch.clothes });

function layers(s: AvatarSpec): Layers {
  const key = JSON.stringify([s.char, s.skin, s.hair, s.clothes, s.acc, s.bg, s.bgColor]);
  let l = layerCache.get(key);
  if (l) return l;
  const ch = charById(s.char);
  const p = colorsOf(s, ch);
  const mk = (draw: (c: Ctx) => void) => {
    const cv = newCanvas(AV_SIZE, AV_SIZE);
    const c = cv.getContext('2d')!;
    c.scale(S, S);
    draw(c);
    return cv;
  };
  const bgKind = s.bg ?? 'none';
  const bg = bgKind === 'none' ? null : mk((c) => {
    const bg = bgKind;
    {
      const col = s.bgColor ?? '#7c5cff';
      const g = c.createLinearGradient(0, 0, 0, 512);
      g.addColorStop(0, shade(col, 0.35));
      g.addColorStop(1, col);
      c.fillStyle = g;
      c.beginPath();
      if (bg === 'circle') c.arc(256, 256, 252, 0, Math.PI * 2);
      else c.roundRect(4, 4, 504, 504, 56);
      c.fill();
    }
  });
  const back = mk((c) => {
    // neck + shoulders
    rrect(c, HX - 34, HY + 80, 68, 90, 20, ch.group === 'Mascotas' && ch.id === 'robot' ? shade(p.skin, -0.25) : shade(p.skin, -0.1));
    c.beginPath();
    c.moveTo(HX - 170, 512);
    c.bezierCurveTo(HX - 170, HY + 150, HX - 120, HY + 140, HX - 40, HY + 140);
    c.lineTo(HX + 40, HY + 140);
    c.bezierCurveTo(HX + 120, HY + 140, HX + 170, HY + 150, HX + 170, 512);
    c.closePath();
    c.fillStyle = p.clothes;
    c.fill();
    c.beginPath();
    c.moveTo(HX - 40, HY + 140);
    c.quadraticCurveTo(HX, HY + 190, HX + 40, HY + 140);
    c.fillStyle = shade(p.clothes, -0.2);
    c.fill();
  });
  const head = mk((c) => {
    ch.back?.(c, p);
    ch.head(c, p);
  });
  const front = mk((c) => {
    ch.front?.(c, p);
    const acc = accOf(s, ch);
    if (acc && acc !== 'gafas' && acc !== 'sol') accessory(c, acc, ch, p);
  });
  l = { bg, back, head, front };
  if (layerCache.size > 8) layerCache.delete(layerCache.keys().next().value!);
  layerCache.set(key, l);
  return l;
}

const seedOf = (id: string) => [...id].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 97;

/** Draws the avatar `t` seconds into its clip on `out` (AV_SIZE × AV_SIZE). `mouth`: decoded track, or null. */
export function drawAvatar(out: HTMLCanvasElement, s: AvatarSpec, t: number, track: Uint8Array | null, demo = false) {
  const c = out.getContext('2d')!;
  const ch = charById(s.char);
  const p = colorsOf(s, ch);
  const expr = s.expr ?? 'neutral';
  const L = layers(s);
  const seed = seedOf(s.char);
  let m = mouthAt(track, t);
  if (demo) {
    // the tool's preview: babble without a voice
    const o = Math.max(0, Math.sin(t * 9) * 0.5 + Math.sin(t * 5.3) * 0.5);
    m = { a: [Viseme.A, Viseme.E, Viseme.O, Viseme.A][Math.floor(t * 3) % 4], b: Viseme.A, k: 0, open: (t % 3) < 2.2 ? o : 0 };
  }
  const talk = m.open;
  const tilt = (2.2 * Math.sin(t * 0.9 + seed) + 1.1 * Math.sin(t * 2.3 + seed * 0.3) + talk * 1.5 * Math.sin(t * 7)) * (Math.PI / 180);
  const dx = 3 * Math.sin(t * 0.6 + seed);
  const dy = 3 * Math.sin(t * 1.7 + seed) + talk * 3;
  const breathe = 1.5 * Math.sin(t * 1.3);
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, AV_SIZE, AV_SIZE);
  const bg = s.bg ?? 'none';
  if (L.bg) {
    c.drawImage(L.bg, 0, 0); // the card / circle itself doesn't move
    c.save();
    c.beginPath();
    if (bg === 'circle') c.arc(256 * S, 256 * S, 252 * S, 0, Math.PI * 2);
    else c.roundRect(4 * S, 4 * S, 504 * S, 504 * S, 56 * S);
    c.clip();
  }
  c.drawImage(L.back, 0, breathe * S);
  c.translate((HX + dx) * S, (PIVOT_Y + dy) * S);
  c.rotate(tilt);
  c.translate(-HX * S, -PIVOT_Y * S);
  c.drawImage(L.head, 0, 0);
  c.save();
  c.scale(S, S);
  const look = 3 * Math.sin(t * 0.37 + seed);
  eyes(c, ch, expr, blinkAt(t, seed), look);
  brows(c, ch, p, expr, talk * 3);
  mouth(c, ch, p, expr, m);
  const acc = accOf(s, ch);
  if (acc === 'gafas' || acc === 'sol') accessory(c, acc, ch, p);
  c.restore();
  c.drawImage(L.front, 0, 0);
  if (L.bg) c.restore();
  c.setTransform(1, 0, 0, 1, 0, 0);
}

/* ---------- frames for the player and the export ---------- */

const tracks = new Map<string, Uint8Array>();
const slots = new Map<string, HTMLCanvasElement>();
function trackOf(s: AvatarSpec) {
  if (!s.mouth) return null;
  let t = tracks.get(s.mouth);
  if (!t) {
    t = decodeMouth(s.mouth);
    if (tracks.size > 16) tracks.delete(tracks.keys().next().value!);
    tracks.set(s.mouth, t);
  }
  return t;
}

/**
 * The avatar's frame `t` seconds into its clip. `slot`: one canvas per place it is shown (a clip on the timeline, an
 * export layer), so two copies of the same avatar never draw over each other.
 */
export function avatarFrame(s: AvatarSpec, t: number, slot: string): HTMLCanvasElement {
  let cv = slots.get(slot);
  if (!cv) {
    cv = newCanvas(AV_SIZE, AV_SIZE);
    slots.set(slot, cv);
  }
  drawAvatar(cv, s, t, trackOf(s));
  return cv;
}
export const releaseAvatarSlot = (slot: string) => slots.delete(slot);
