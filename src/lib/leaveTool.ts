import { useEffect } from 'react';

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
