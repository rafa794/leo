/**
 * The one place that records when something doesn't run on the native GPU engine, and why (phase 2 of the native
 * plan, docs/agents/native-inventory.md), listed in Configuración › Rendimiento; nothing leaves the device: the last
 * entries stay in localStorage so a session over adb (or a bug report) can read them.
 */
export type Engine = 'gpu' | 'cpu' | 'web' | 'native';
export interface EngineNote {
  at: number;
  /** what was being done: 'export', 'preview', 'ai:<model>'… */
  area: string;
  /** what it ran on instead of the native GPU */
  engine: Engine;
  reason: string;
}

const KEY = 'orion.engineLog';
const MAX = 50;

export function noteEngine(area: string, engine: Engine, reason: string) {
  console.info(`[engine] ${area} → ${engine}: ${reason}`);
  try {
    const list: EngineNote[] = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    list.push({ at: Date.now(), area, engine, reason: reason.slice(0, 300) });
    localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX)));
  } catch {
    /* storage full or unavailable: the console line is enough */
  }
}

export function engineNotes(): EngineNote[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]');
  } catch {
    return [];
  }
}

export function clearEngineNotes() {
  localStorage.removeItem(KEY);
}

