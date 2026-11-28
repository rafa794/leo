/**
 * Leo 0.1.3 (dev builds) briefly made light "proxy" copies of 4K videos for the preview. It was too slow on phones
 * (minutes per video) and took resources while editing, so it was removed: this only frees the space they used.
 */
export async function removeOldProxies() {
  try {
    const root = await navigator.storage?.getDirectory?.();
    if (!root) return;
    const names: string[] = [];
    for await (const name of (root as unknown as { keys: () => AsyncIterable<string> }).keys()) if (name.startsWith('orion-proxy-')) names.push(name);
    for (const n of names) await root.removeEntry(n).catch(() => {});
    localStorage.removeItem('orion.proxyUsed');
    localStorage.removeItem('orion.previewProxy');
  } catch {
    /* nothing to free */
  }
}
