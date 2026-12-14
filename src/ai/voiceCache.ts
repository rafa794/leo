/** «Mejorar voz» results kept on the device (16-bit samples in the Cache API), newest ones only. */
const NAME = 'orion-voice-fx-v1';
const MAX_BYTES = 200 << 20; // ~17 min of stereo
const url = (key: string) => `https://leo.local/voice-fx/${encodeURIComponent(key)}`;

export async function loadFx(key: string, sampleRate: number): Promise<AudioBuffer | null> {
  try {
    const r = await (await caches.open(NAME)).match(url(key));
    if (!r) return null;
    const channels = Number(r.headers.get('x-channels')) || 1;
    const pcm = new Int16Array(await r.arrayBuffer());
    const n = Math.floor(pcm.length / channels);
    if (!n) return null;
    const out = new AudioBuffer({ length: n, numberOfChannels: channels, sampleRate });
    for (let c = 0; c < channels; c++) {
      const d = out.getChannelData(c);
      for (let i = 0, o = c * n; i < n; i++) d[i] = pcm[o + i] / 32767;
    }
    return out;
  } catch {
    return null; // no storage: it's processed again
  }
}

export async function saveFx(key: string, buf: AudioBuffer): Promise<void> {
  try {
    const n = buf.length, channels = buf.numberOfChannels;
    const pcm = new Int16Array(n * channels);
    for (let c = 0; c < channels; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0, o = c * n; i < n; i++) pcm[o + i] = Math.round(Math.max(-1, Math.min(1, d[i])) * 32767);
    }
    const store = await caches.open(NAME);
    await store.put(url(key), new Response(pcm.buffer, { headers: { 'x-channels': String(channels), 'x-bytes': String(pcm.byteLength) } }));
    // oldest first: make room
    const sizes = await Promise.all((await store.keys()).map(async (k) => ({ k, b: Number((await store.match(k))?.headers.get('x-bytes')) || 0 })));
    let total = sizes.reduce((a, x) => a + x.b, 0);
    for (const x of sizes) {
      if (total <= MAX_BYTES || x.k.url === url(key)) break;
      await store.delete(x.k);
      total -= x.b;
    }
  } catch {
    /* storage full or blocked: only this session keeps it */
  }
}
