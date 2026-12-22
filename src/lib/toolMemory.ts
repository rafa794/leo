/**
 * Memory back when a photo tool closes (Retrato, Maquillaje, Remodelar, Borrar, Pincel, Quitar fondo…).
 *
 * Measured on a Galaxy S22 (docs/agents/performance.md): every tool left its canvases, GPU textures and AI model
 * behind, the WebView grew past ~1.7 GB after Retrato + Maquillaje and Android killed Leo (LOW_MEMORY) while it was
 * on screen. Two parts:
 * - `useToolMemory()` in each tool's editor component: canvases the tool put on the page are shrunk to 0 × 0 once it
 *   closes (a detached canvas keeps its pixels — and its GPU copy — until the garbage collector gets to it, which on
 *   Android can be never in time).
 * - `onToolRelease(fn)`: modules register what they hold (GPU textures, cached maps, idle AI workers); it all runs
 *   when the LAST open tool closes. Each releaser must leave its module able to rebuild on next use.
 */
import { useEffect, useState } from 'react';

const releasers = new Set<() => void>();
let open = 0;
let timer = 0;

/** Register something to free when no tool is open any more (call once, at module load). */
export function onToolRelease(fn: () => void) {
  releasers.add(fn);
}

/** Free every registered cache now (also used before a full-size pass). Errors in one releaser don't stop the rest. */
export function releaseToolMemory() {
  clearTimeout(timer);
  for (const f of releasers)
    try {
      f();
    } catch (e) {
      console.warn('releaseToolMemory', e);
    }
}

/** releaseToolMemory one releaser per task (a save right after a tool: all at once held the page ~90 ms on the S22). */
export async function releaseToolMemorySoon() {
  clearTimeout(timer);
  for (const f of [...releasers]) {
    try {
      f();
    } catch (e) {
      console.warn('releaseToolMemory', e);
    }
    await new Promise((res) => setTimeout(res, 0));
  }
}

/** Canvases are only shrunk when this many pixels or more (small icons aren't worth it). */
const MIN_PX = 64 * 64;

class Watch {
  private added = new Set<HTMLCanvasElement>();
  private mo: MutationObserver | null = null;
  constructor() {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    // started while the tool renders for the first time, so the canvases of its own first commit are seen too
    this.mo = new MutationObserver((list) => this.take(list));
    this.mo.observe(document.documentElement, { childList: true, subtree: true });
    open++;
  }
  private take(list: MutationRecord[]) {
    for (const m of list)
      m.addedNodes.forEach((n) => {
        if (n instanceof HTMLCanvasElement) this.added.add(n);
        else if (n instanceof Element) n.querySelectorAll('canvas').forEach((c) => this.added.add(c));
      });
  }
  stop() {
    if (!this.mo) return;
    this.take(this.mo.takeRecords());
    this.mo.disconnect();
    this.mo = null;
    open = Math.max(0, open - 1);
    const added = this.added;
    this.added = new Set();
    // after React has finished removing the tool (and anything it moved is back on the page)
    setTimeout(() => {
      for (const c of added)
        if (!c.isConnected && c.dataset.keep === undefined && c.width * c.height >= MIN_PX) {
          c.width = 0;
          c.height = 0;
        }
      if (!open) {
        clearTimeout(timer);
        timer = window.setTimeout(() => !open && releaseToolMemory(), 300);
      }
    }, 0);
  }
}

/** Call at the top of a tool's editor component (mounted while the tool is open). */
export function useToolMemory() {
  const [w] = useState(() => new Watch());
  useEffect(() => () => w.stop(), [w]);
}
