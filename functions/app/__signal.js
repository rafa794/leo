/**
 * Cloudflare Pages Function: WebRTC signaling for «Dibujar con el móvil» on the web version
 * (/app/__signal?room=…, websocket). Forwards to the Durable Object of workers/hand-signal (binding HAND_SIGNAL).
 * Only the WebRTC handshake passes here; the drawn letters go straight phone → computer and nothing is stored.
 */
export async function onRequest({ request, env }) {
  if (!env.HAND_SIGNAL) return new Response('signaling not set up', { status: 503 });
  const room = new URL(request.url).searchParams.get('room') ?? '';
  if (!/^[a-f0-9]{32}$/.test(room)) return new Response('bad room', { status: 400 });
  return env.HAND_SIGNAL.get(env.HAND_SIGNAL.idFromName(room)).fetch(request);
}
