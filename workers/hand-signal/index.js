/**
 * «Dibujar con el móvil» on the web version: WebRTC signaling only (offer / answer / ICE), never the drawings.
 * One Durable Object per random room code relays text messages between the two peers (computer + phone) in memory;
 * nothing is stored. The Pages Function functions/app/__signal.js forwards /app/__signal?room=… here.
 */
export class Room {
  constructor(state) {
    this.state = state;
  }
  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('websocket only', { status: 426 });
    const peers = this.state.getWebSockets();
    if (peers.length >= 2) return new Response('room full', { status: 409 });
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server);
    for (const p of peers) p.send(JSON.stringify({ type: 'peer' }));
    if (peers.length) server.send(JSON.stringify({ type: 'peer' }));
    return new Response(null, { status: 101, webSocket: client });
  }
  webSocketMessage(ws, msg) {
    if (typeof msg !== 'string' || msg.length > 20000) return;
    for (const p of this.state.getWebSockets()) if (p !== ws) p.send(msg);
  }
  webSocketClose(ws) {
    for (const p of this.state.getWebSockets()) if (p !== ws) p.send(JSON.stringify({ type: 'bye' }));
  }
}

export default {
  async fetch(request, env) {
    const room = new URL(request.url).searchParams.get('room') ?? '';
    if (!/^[a-f0-9]{32}$/.test(room)) return new Response('bad room', { status: 400 });
    return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(request);
  },
};
