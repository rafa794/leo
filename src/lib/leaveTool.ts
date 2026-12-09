import { useEffect } from 'react';
import { useBack } from './backButton';

/**
 * Jumping to another tool while one is open (computers: the rail and the tool lists stay visible next to it): the open
 * tool closes as if ✕ was pressed (nothing applied) and the new one opens. No "apply or cancel first".
 */
const EVT = 'leo-leave-tool';
export const leaveTools = () => window.dispatchEvent(new Event(EVT));

/** A full-screen / docked tool closes itself when the user goes somewhere else. */
export function useLeaveTool(close: () => void, active = true) {
  useEffect(() => {
    if (!active) return;
    window.addEventListener(EVT, close);
    return () => window.removeEventListener(EVT, close);
  }, [active, close]);
}

/**
 * The usual wiring of a full-screen photo tool: the phone's back button takes back its last step (`steps.run`), or
 * closes it keeping the work (no «Aplicar») when there is none and it isn't `busy`; ⌘Z / ⇧⌘Z are its steps; going to
 * another tool closes it the same way.
 */
export function useToolSteps(close: () => void, steps: { can: () => boolean; run: () => void; canRedo: () => boolean; redo: () => void }, busy?: () => boolean) {
  useLeaveTool(close);
  useBack(() => (steps.can() ? steps.run() : busy?.() ? undefined : close()), steps);
}
