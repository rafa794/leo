export interface SilenceOptions {
  sensitivity: number;
  minPause: number;
  pad: number;
}
export const SILENCE_DEFAULTS: SilenceOptions = { sensitivity: 0.5, minPause: 0.5, pad: 0.12 };

export type SilenceLevel = 'suave' | 'normal' | 'agresivo';
/**
 * The phone's one-tap choice. «Normal» = the fine settings (Configuración, defaults above); «Suave» only cuts long
 * pauses and leaves more air; «Agresivo» cuts short breaths too, tighter.
 */
export function silencePreset(level: SilenceLevel, base: SilenceOptions = SILENCE_DEFAULTS): SilenceOptions {
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  if (level === 'suave') return { sensitivity: clamp(base.sensitivity - 0.2), minPause: base.minPause * 1.8, pad: base.pad * 1.5 };
  if (level === 'agresivo') return { sensitivity: clamp(base.sensitivity + 0.2), minPause: Math.max(0.2, base.minPause * 0.5), pad: base.pad * 0.6 };
  return { ...base };
}

