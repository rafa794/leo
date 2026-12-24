import { useState } from 'react';
import { create } from 'zustand';
import { Combine, Contrast, Droplet, Scan } from 'lucide-react';
import Range from '../Range';
import WorkLoader from '../loaders/WorkLoader';
import { useEditor } from '../../store/editor';
import type { MediaClip } from '../../types';
import { INTEGRATE_DEFAULTS, integrateLayer, type IntegrateOptions } from '../../lib/integrate';

/** One «Integrar» at a time; the cover on the viewer follows it. */
const useJob = create<{ busy: boolean; progress: number; cancel?: () => void }>(() => ({ busy: false, progress: 0 }));

/** Runs «Integrar» on a layer (with the magic loading cover on the picture); errors go to the status line. */
export async function runIntegrate(clipId: string, o: IntegrateOptions = INTEGRATE_DEFAULTS) {
  if (useJob.getState().busy) return;
  const ctrl = new AbortController();
  useJob.setState({ busy: true, progress: 0, cancel: () => ctrl.abort() });
  try {
    await integrateLayer(clipId, o, (p) => useJob.setState({ progress: p }), ctrl.signal);
  } catch (e) {
    if (!ctrl.signal.aborted) useEditor.getState().setStatus(e instanceof Error ? e.message : 'No se pudo integrar');
  } finally {
    useJob.setState({ busy: false });
  }
}

/** The loading cover over the viewer while «Integrar» works. */
export function IntegrateCover() {
  const { busy, progress, cancel } = useJob();
  return busy ? <WorkLoader key="integrate" label="Integrando la capa en la foto…" progress={progress} onCancel={() => (cancel?.(), useJob.setState({ busy: false }))} /> : null;
}

/**
 * «Integrar» panel (a photo layer over another photo, e.g. a face on another person): one button lines the faces up,
 * matches the colour and melts the edge; the three sliders redo it (from the picture before) when you let go.
 */
export function IntegratePanel({ clip }: { clip: MediaClip }) {
  const [o, setO] = useState<IntegrateOptions>(INTEGRATE_DEFAULTS);
  const busy = useJob((s) => s.busy);
  const done = !!clip.integrateFrom;
  const redo = (next: IntegrateOptions) => {
    if (done) void runIntegrate(clip.id, { ...next, align: false });
  };
  const slider = (key: 'color' | 'edge' | 'blend', label: string, icon: React.ReactNode) => (
    <label className="integrate-row" title={label}>
      {icon}
      <span>{label}</span>
      <Range
        min={0}
        max={100}
        value={Math.round(o[key] * 100)}
        disabled={busy}
        onChange={(e) => setO({ ...o, [key]: Number(e.target.value) / 100 })}
        onPointerUp={() => redo(o)}
        onKeyUp={() => redo(o)}
      />
    </label>
  );
  return (
    <div className="integrate" data-testid="integrate-panel">
      <button className="cta" data-testid="integrate-go" disabled={busy} onClick={() => void runIntegrate(clip.id, { ...o, align: true })}>
        <Combine size={20} /> {done ? 'Encajar otra vez' : 'Integrar'}
      </button>
      {slider('color', 'Color', <Contrast size={18} />)}
      {slider('edge', 'Bordes', <Scan size={18} />)}
      {slider('blend', 'Fundir', <Droplet size={18} />)}
      <p className="hint">Encaja la cara de esta capa sobre la de debajo, iguala la luz y funde el borde. Úsalo con fotos de personas que estén de acuerdo.</p>
    </div>
  );
}
