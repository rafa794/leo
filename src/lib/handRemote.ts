import qrcode from 'qrcode-generator';
import type { HandData, Stroke } from './handFont';

/** «Dibujar con el móvil»: bridge to the desktop app's LAN server (electron/handRemote.cjs); null in the browser */
export interface HandRemoteBridge {
  start: (chars: string[]) => Promise<string>;
  setState: (s: { done?: string[]; pen?: number }) => void;
  stop: () => void;
  onCell: (cb: (ch: string, strokes: Stroke[]) => void) => () => void;
}
export const handRemote = (): HandRemoteBridge | null =>
  (window as unknown as { orionApp?: { handRemote?: HandRemoteBridge } }).orionApp?.handRemote ?? null;

/** a letter drawn on the phone replaces the first version of that letter (the same as drawing it here) */
export function applyRemoteCell(data: HandData, ch: string, strokes: Stroke[]): HandData {
  const cell = data.cells[ch] ?? {};
  const drawn = cell.drawn?.length ? [...cell.drawn] : [[]];
  drawn[0] = strokes;
  return { ...data, cells: { ...data.cells, [ch]: { ...cell, drawn } } };
}

/** QR code as one SVG path (unit = one module, 4-module quiet zone) */
export function qrPath(text: string): { size: number; d: string } {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
  return { size: n + 8, d };
}

/** same check as cleanStrokes in electron/handRemote.cjs: flat [x, y…] lists inside the pad, rounded */
export function cleanStrokes(v: unknown): Stroke[] | null {
  if (!Array.isArray(v) || v.length > 200) return null;
  const out: Stroke[] = [];
  for (const s of v) {
    if (!Array.isArray(s) || s.length < 2 || s.length > 4000 || s.length % 2) return null;
    if (!s.every((n) => typeof n === 'number' && Number.isFinite(n) && n > -1 && n < 3)) return null;
    out.push(s.map((n: number) => Math.round(n * 1000) / 1000));
  }
  return out;
}

/**
 * Web version: the phone opens /app/hand-remote.html?room=…; the letters travel straight phone → computer over a
 * WebRTC data channel. Only the handshake goes through /app/__signal (Cloudflare, relays, stores nothing).
 * Free public STUN, no TURN: when the networks don't allow a direct link the phone shows a clear message.
 */
export function webHandRemote(): HandRemoteBridge {
  let ws: WebSocket | null = null;
  let pc: RTCPeerConnection | null = null;
  let chars: string[] = [];
  let state: { done?: string[]; pen?: number } = {};
  const cbs = new Set<(ch: string, s: Stroke[]) => void>();
  const stop = () => {
    ws?.close();
    pc?.close();
    ws = pc = null;
  };
  const connect = () => {
    pc?.close();
    const p = (pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }] }));
    const dc = p.createDataChannel('hand');
    dc.onmessage = (m) => {
      let j: { type?: string; ch?: unknown; strokes?: unknown };
      try {
        j = JSON.parse(String(m.data));
      } catch {
        return;
      }
      if (j.type === 'hello') dc.send(JSON.stringify({ type: 'state', state: { chars, done: [], pen: 0.06, ...state } }));
      if (j.type === 'cell' && typeof j.ch === 'string' && chars.includes(j.ch)) {
        const s = cleanStrokes(j.strokes);
        if (s) cbs.forEach((cb) => cb(j.ch as string, s));
      }
    };
    p.onicecandidate = (e) => e.candidate && ws?.readyState === 1 && ws.send(JSON.stringify({ type: 'ice', c: e.candidate }));
    void p.createOffer().then(async (o) => {
      await p.setLocalDescription(o);
      ws?.send(JSON.stringify({ type: 'offer', sdp: p.localDescription }));
    });
  };
  return {
    start: (c) =>
      new Promise((ok, no) => {
        chars = c;
        const room = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
        const sig = new URL(`__signal?room=${room}`, location.href).href.replace(/^http/, 'ws');
        ws = new WebSocket(sig);
        ws.onopen = () => ok(new URL(`hand-remote.html?room=${room}`, location.href).href);
        ws.onerror = () => no(new Error('signal'));
        ws.onmessage = async (m) => {
          const j = JSON.parse(String(m.data));
          if (j.type === 'peer') connect();
          else if (j.type === 'answer') await pc?.setRemoteDescription(j.sdp);
          else if (j.type === 'ice') await pc?.addIceCandidate(j.c).catch(() => {});
        };
      }),
    setState: (s) => (state = { ...state, ...s }),
    stop,
    onCell: (cb) => {
      cbs.add(cb);
      return () => cbs.delete(cb);
    },
  };
}
