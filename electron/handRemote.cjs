// «Dibujar con el móvil» (handwriting font): a tiny HTTP server on the local network, open only while the desktop
// dialog is open. The phone scans a QR with a random one-time token, gets one self-contained page with a drawing
// pad and posts each letter's strokes back. No internet, no relay: phone and computer must share the Wi-Fi.
// No Electron imports here so the unit test can run it in Node.
const http = require('node:http');
const os = require('node:os');
const crypto = require('node:crypto');

/** first private IPv4 address of this machine (what the phone can reach on the same Wi-Fi) */
function lanIp() {
  const all = Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal);
  const priv = all.find((a) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address));
  return (priv ?? all[0])?.address ?? '127.0.0.1';
}

/** a stroke is a flat [x, y, x, y…] list in the pad's 1.25 × 1 box */
function cleanStrokes(v) {
  if (!Array.isArray(v) || v.length > 200) return null;
  const out = [];
  for (const s of v) {
    if (!Array.isArray(s) || s.length < 2 || s.length > 4000 || s.length % 2) return null;
    if (!s.every((n) => typeof n === 'number' && Number.isFinite(n) && n > -1 && n < 3)) return null;
    out.push(s.map((n) => Math.round(n * 1000) / 1000));
  }
  return out;
}

/**
 * @param {{ chars: string[], onCell: (ch: string, strokes: number[][]) => void, host?: string, page: string }} o
 * @returns {Promise<{ url: string, setState: (s: object) => void, close: () => void }>}
 */
function startHandRemote(o) {
  const token = crypto.randomBytes(16).toString('hex');
  let state = { chars: o.chars, done: [], pen: 0.06, name: '' };
  const base = `/h/${token}`;
  const server = http.createServer((req, res) => {
    const url = (req.url || '').split('?')[0];
    const send = (code, type, body) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(body);
    };
    if (!url.startsWith(base)) return send(404, 'text/plain', 'not found');
    const rest = url.slice(base.length);
    if (req.method === 'GET' && (rest === '' || rest === '/')) return send(200, 'text/html; charset=utf-8', o.page);
    if (req.method === 'GET' && rest === '/state') return send(200, 'application/json', JSON.stringify(state));
    if (req.method === 'POST' && rest === '/cell') {
      let body = '';
      req.on('data', (c) => {
        body += c;
        if (body.length > 400_000) req.destroy();
      });
      req.on('end', () => {
        try {
          const j = JSON.parse(body);
          const strokes = cleanStrokes(j.strokes);
          if (typeof j.ch !== 'string' || !state.chars.includes(j.ch) || !strokes) return send(400, 'text/plain', 'bad');
          o.onCell(j.ch, strokes);
          return send(200, 'application/json', '{"ok":true}');
        } catch {
          return send(400, 'text/plain', 'bad');
        }
      });
      return;
    }
    send(404, 'text/plain', 'not found');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '0.0.0.0', () => {
      const port = server.address().port;
      resolve({
        url: `http://${o.host ?? lanIp()}:${port}${base}`,
        setState: (s) => (state = { ...state, ...s }),
        close: () => {
          server.closeAllConnections?.();
          server.close();
        },
      });
    });
  });
}

module.exports = { startHandRemote, cleanStrokes, lanIp };
