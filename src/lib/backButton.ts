import { useEffect, useReducer, useRef } from 'react';
/**
 * The phone's back button (and back gesture) = "undo the last step", like the ↶ arrow — inside a tool too.
 *
 * No native plugin: Android's WebView goes "back" in the page history when it can, so the editor keeps one extra
 * history entry; each back press pops it (`popstate`), we put it back and run the newest handler. Tools register a
 * handler while open (`onBack`): it undoes their last stroke, or closes the tool when there is nothing left to undo.
 * On the start screen the entry is not put back, so a back press there leaves the app as usual.
 */
type Handler = () => boolean;
const stack: Handler[] = [];
let fallback: Handler | null = null;
let armed = false;
let quietUntil = 0; // our own history.back() / quick re-arms must not count as a press

/** Registers a handler (newest first); returns the function that removes it. */
export function onBack(h: Handler) {
  stack.push(h);
  return () => {
    const i = stack.lastIndexOf(h);
    if (i >= 0) stack.splice(i, 1);
  };
}

const pop = () => {
  if (!armed) return;
  if (performance.now() < quietUntil) return rearm();
  for (let i = stack.length - 1; i >= 0; i--) if (stack[i]()) return rearm();
  if (fallback?.()) return rearm();
  armed = false; // nothing to do here: the next back press does what the system does
};
/** What the phone's back does, from a button (the loaders' ✕): the newest handler, else the editor's own. */
export function pressBack() {
  for (let i = stack.length - 1; i >= 0; i--) if (stack[i]()) return true;
  return !!fallback?.();
}
/** Android: MainActivity asks this first on every back press (history entries pushed without a tap can be skipped by
 * the WebView, which then closed the app); true = handled, false = the system's back (leave the app). */
if (typeof window !== 'undefined') (window as unknown as { __orionBack?: () => boolean }).__orionBack = () => (fallback || stack.length ? pressBack() : false);
const rearm = () => {
  history.pushState({ leoBack: 1 }, '');
  armed = true;
};

/** The editor is open: back presses come to us. `f` = what back does when no tool handles it (the editor's undo). */
export function armBack(f: Handler) {
  fallback = f;
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('popstate', pop);
  if (!armed) {
    quietUntil = Math.max(quietUntil, performance.now() + 50);
    rearm();
  }
  return () => {
    window.removeEventListener('popstate', pop);
    fallback = null;
    if (armed) {
      armed = false;
      quietUntil = performance.now() + 400;
      history.back(); // drop our entry
    }
  };
}

/** Tools' "is there a step to undo, and undo it" for ⌘Z (never closes the tool, unlike the back button). */
const undoers: { can: () => boolean; undo: () => void; canRedo: () => boolean; redo: () => void }[] = [];

/**
 * React: while the component is mounted, a back press runs `fn` (always the latest one). With `undo`, ⌘Z / Ctrl+Z
 * on computers runs `undo.run` when `undo.can()` (the tool's last stroke), and is swallowed otherwise.
 */
export function useBack(fn: () => void, undo?: { can: () => boolean; run: () => void; canRedo?: () => boolean; redo?: () => void }) {
  const ref = useRef(fn);
  ref.current = fn;
  const u = useRef(undo);
  u.current = undo;
  useEffect(() => {
    const entry = { can: () => !!u.current?.can(), undo: () => u.current?.run(), canRedo: () => !!u.current?.canRedo?.(), redo: () => u.current?.redo?.() };
    undoers.push(entry);
    toolStepsChanged();
    const off = onBack(() => (ref.current(), true));
    return () => {
      off();
      const i = undoers.indexOf(entry);
      if (i >= 0) undoers.splice(i, 1);
      toolStepsChanged();
    };
  }, []);
}

/**
 * Computers: ⌘Z / Ctrl+Z inside an open tool (Borrador, Pincel, Remodelar, Retrato…) = its own last step, like the
 * phone's back button — but it never closes the tool. With no tool open the editor's own ⌘Z undoes the project.
 */
if (typeof window !== 'undefined')
  window.addEventListener(
    'keydown',
    (e) => {
      const k = e.key.toLowerCase();
      const isRedo = (e.metaKey || e.ctrlKey) && ((e.shiftKey && k === 'z') || (e.ctrlKey && !e.shiftKey && k === 'y'));
      const isUndo = (e.metaKey || e.ctrlKey) && !e.shiftKey && k === 'z';
      if (!(isUndo || isRedo) || !undoers.length) return;
      const el = e.target;
      if (el instanceof HTMLElement && el.closest('input, textarea, [contenteditable]')) return;
      e.preventDefault();
      e.stopImmediatePropagation(); // inside a tool: the tool's step, never the project behind it
      const top = undoers[undoers.length - 1];
      if (isRedo) {
        if (top.canRedo()) top.redo();
      } else if (top.can()) top.undo();
    },
    true,
  );

/**
 * The editor's main ↶ ↷ (the phone's pill on the photo) while a tool with steps is open: that tool's steps, so there is
 * one undo / redo on screen, never a second one inside the tool (maintainer's rule, 23 Dec 2026). Tools call
 * `toolStepsChanged()` after a step changes; null = no such tool open (the project's own undo).
 */
const stepsEvt = new EventTarget();
export const toolStepsChanged = () => stepsEvt.dispatchEvent(new Event('c'));
export function useOpenToolSteps() {
  const [, force] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    stepsEvt.addEventListener('c', force);
    return () => stepsEvt.removeEventListener('c', force);
  }, []);
  const t = undoers[undoers.length - 1];
  return t ? { can: t.can(), canRedo: t.canRedo(), undo: t.undo, redo: t.redo } : null;
}
