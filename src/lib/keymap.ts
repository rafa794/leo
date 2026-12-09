/**
 * Configurable keyboard shortcuts (Configuración → Atajos). Each action has keys from a preset (Leo = CapCut-like,
 * Premiere Pro, DaVinci Resolve) that the user can change one by one. Stored in localStorage `orion.keymap`
 * ({ preset, custom }); `custom` only holds the actions the user changed.
 * A combo is written like 'mod+shift+z' (mod = ⌘ on Mac, Ctrl elsewhere), keys in lower case, letters / digits
 * by their physical key (so ⌥ combos work on a Mac, where ⌥C types «ç»).
 */
import { create } from 'zustand';

export type ActionId =
  | 'playPause' | 'split' | 'trimLeft' | 'trimRight' | 'delete' | 'undo' | 'redo' | 'copy' | 'cut' | 'paste' | 'duplicate'
  | 'copyAttrs' | 'pasteAttrs' | 'selectAll' | 'selectLeft' | 'selectRight' | 'deselect' | 'link' | 'unlink' | 'syncAudio'
  | 'mute' | 'keyframe' | 'prevFrame' | 'nextFrame' | 'jumpBack' | 'jumpForward' | 'prevEdit' | 'nextEdit' | 'goStart'
  | 'goEnd' | 'zoomIn' | 'zoomOut' | 'zoomFit' | 'snap' | 'compound' | 'ungroup' | 'save' | 'export' | 'import'
  | 'settings' | 'fullView' | 'frameToPhoto';

export const ACTION_GROUPS: { name: string; actions: [ActionId, string][] }[] = [
  {
    name: 'Reproducción',
    actions: [
      ['playPause', 'Reproducir / pausa'],
      ['prevFrame', 'Fotograma anterior'],
      ['nextFrame', 'Fotograma siguiente'],
      ['jumpBack', 'Retroceder (salto de Configuración)'],
      ['jumpForward', 'Avanzar (salto de Configuración)'],
      ['prevEdit', 'Ir al corte anterior'],
      ['nextEdit', 'Ir al corte siguiente'],
      ['goStart', 'Ir al principio'],
      ['goEnd', 'Ir al final'],
      ['fullView', 'Vista completa'],
    ],
  },
  {
    name: 'Edición',
    actions: [
      ['split', 'Cortar en la aguja'],
      ['trimLeft', 'Borrar lo de antes de la aguja'],
      ['trimRight', 'Borrar lo de después de la aguja'],
      ['delete', 'Borrar'],
      ['undo', 'Deshacer'],
      ['redo', 'Rehacer'],
      ['copy', 'Copiar'],
      ['cut', 'Cortar (al portapapeles)'],
      ['paste', 'Pegar'],
      ['duplicate', 'Duplicar'],
      ['copyAttrs', 'Copiar atributos'],
      ['pasteAttrs', 'Pegar atributos…'],
      ['mute', 'Quitar / activar audio'],
      ['keyframe', 'Fotograma clave de posición y tamaño'],
      ['compound', 'Crear clip combinado'],
      ['ungroup', 'Deshacer clip combinado'],
    ],
  },
  {
    name: 'Selección y vínculos',
    actions: [
      ['selectAll', 'Seleccionar todo'],
      ['selectLeft', 'Seleccionar todo a la izquierda de la aguja'],
      ['selectRight', 'Seleccionar todo a la derecha de la aguja'],
      ['deselect', 'Quitar la selección'],
      ['link', 'Vincular clips'],
      ['unlink', 'Desvincular clips'],
      ['syncAudio', 'Sincronizar audio por la forma de onda'],
    ],
  },
  {
    name: 'Línea de tiempo',
    actions: [
      ['zoomIn', 'Acercar'],
      ['zoomOut', 'Alejar'],
      ['zoomFit', 'Ajustar a la ventana'],
      ['snap', 'Imán (activar / desactivar)'],
    ],
  },
  {
    name: 'Proyecto',
    actions: [
      ['save', 'Guardar'],
      ['export', 'Exportar'],
      ['import', 'Importar medios'],
      ['settings', 'Configuración'],
      ['frameToPhoto', 'Fotograma a foto'],
    ],
  },
];

export const ACTION_LABEL = Object.fromEntries(ACTION_GROUPS.flatMap((g) => g.actions)) as Record<ActionId, string>;

type Map = Partial<Record<ActionId, string[]>>;

/** Leo's own (CapCut-like) keys. */
const LEO: Record<ActionId, string[]> = {
  playPause: ['space'],
  split: ['mod+b', 's'],
  trimLeft: ['q'],
  trimRight: ['w'],
  delete: ['delete', 'backspace'],
  undo: ['mod+z'],
  redo: ['mod+shift+z', 'mod+y'],
  copy: ['mod+c'],
  cut: ['mod+x'],
  paste: ['mod+v'],
  duplicate: ['mod+d'],
  copyAttrs: ['mod+alt+c'],
  pasteAttrs: ['mod+alt+v'],
  selectAll: ['mod+a'],
  selectLeft: ['[', 'mod+shift+arrowleft'],
  selectRight: [']', 'mod+shift+arrowright'],
  deselect: ['escape'],
  link: ['mod+l'],
  unlink: ['mod+shift+l'],
  syncAudio: ['mod+alt+s'],
  mute: ['m'],
  keyframe: ['k'],
  prevFrame: ['arrowleft'],
  nextFrame: ['arrowright'],
  jumpBack: ['shift+arrowleft'],
  jumpForward: ['shift+arrowright'],
  prevEdit: ['arrowup'],
  nextEdit: ['arrowdown'],
  goStart: ['home'],
  goEnd: ['end'],
  zoomIn: ['+', '=', 'mod+='],
  zoomOut: ['-', 'mod+-'],
  zoomFit: ['shift+z'],
  snap: ['n'],
  compound: ['alt+g'],
  ungroup: ['alt+shift+g'],
  save: ['mod+s'],
  export: ['mod+e'],
  import: ['mod+i'],
  settings: ['mod+,'],
  fullView: ['f'],
  frameToPhoto: ['shift+f'],
};

/** Changes from Leo's keys (everything else stays as in Leo, minus the keys taken here). */
const PRESET_CHANGES: Record<'premiere' | 'davinci', Map> = {
  premiere: {
    split: ['mod+k'],
    trimLeft: ['q'],
    trimRight: ['w'],
    link: ['mod+l'],
    unlink: ['mod+shift+l'],
    selectLeft: ['shift+a'],
    selectRight: ['a'],
    zoomIn: ['='],
    zoomOut: ['-'],
    zoomFit: ['\\'],
    snap: ['s'],
    export: ['mod+m'],
    redo: ['mod+shift+z'],
    keyframe: ['alt+k'],
    fullView: ['`'],
    syncAudio: ['mod+alt+s'],
  },
  davinci: {
    split: ['mod+b', 'mod+\\'],
    trimLeft: ['mod+{', 'mod+shift+['],
    trimRight: ['mod+}', 'mod+shift+]'],
    link: ['mod+alt+l'],
    unlink: ['mod+alt+shift+l'],
    selectLeft: ['mod+y'],
    selectRight: ['y'],
    zoomIn: ['mod+='],
    zoomOut: ['mod+-'],
    zoomFit: ['shift+z'],
    snap: ['n'],
    redo: ['mod+shift+z'],
    export: ['mod+e'],
    fullView: ['p'],
    syncAudio: ['mod+alt+s'],
  },
};

export type Preset = 'leo' | 'premiere' | 'davinci';
export const PRESETS: [Preset, string][] = [
  ['leo', 'Leo (como CapCut)'],
  ['premiere', 'Premiere Pro'],
  ['davinci', 'DaVinci Resolve'],
];

/** The keys of a preset, with no key used by two actions. */
export function presetKeys(p: Preset): Record<ActionId, string[]> {
  const out = structuredClone(LEO);
  if (p === 'leo') return out;
  const ch = PRESET_CHANGES[p];
  const taken = new Set(Object.values(ch).flat());
  for (const id of Object.keys(out) as ActionId[]) {
    if (ch[id]) out[id] = [...ch[id]!];
    else out[id] = out[id].filter((k) => !taken.has(k));
  }
  return out;
}

const KEY = 'orion.keymap';
type Stored = { preset: Preset; custom: Map };

function load(): Stored {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (v && typeof v === 'object' && PRESETS.some(([p]) => p === v.preset)) return { preset: v.preset, custom: v.custom ?? {} };
  } catch {
    /* private mode / broken value */
  }
  return { preset: 'leo', custom: {} };
}

export const useKeymap = create<Stored>(() => load());
useKeymap.subscribe((s) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode */
  }
});

/** The keys in use for every action. */
export function activeKeys(s: Stored = useKeymap.getState()): Record<ActionId, string[]> {
  const base = presetKeys(s.preset);
  for (const [id, keys] of Object.entries(s.custom) as [ActionId, string[]][]) if (keys) base[id] = keys;
  return base;
}

/** Sets an action's keys; a key that another action had is taken from it. */
export function setActionKeys(id: ActionId, keys: string[]) {
  const s = useKeymap.getState();
  const cur = activeKeys(s);
  const custom: Map = { ...s.custom, [id]: keys };
  for (const other of Object.keys(cur) as ActionId[]) {
    if (other === id) continue;
    const left = cur[other].filter((k) => !keys.includes(k));
    if (left.length !== cur[other].length) custom[other] = left;
  }
  useKeymap.setState({ custom });
}

export const resetAction = (id: ActionId) => {
  const custom = { ...useKeymap.getState().custom };
  delete custom[id];
  useKeymap.setState({ custom });
};

export const setPreset = (preset: Preset) => useKeymap.setState({ preset, custom: {} });

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const CODE_KEYS: Record<string, string> = { BracketLeft: '[', BracketRight: ']', Backslash: '\\', Backquote: '`', Comma: ',', Period: '.', Minus: '-', Equal: '=', Slash: '/', Semicolon: ';', Quote: "'" };

/** The combo of a key press, or null for a lone modifier. */
export function comboOf(e: KeyboardEvent): string | null {
  if (['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Dead'].includes(e.key)) return null;
  let k: string;
  if (/^Key[A-Z]$/.test(e.code)) k = e.code.slice(3).toLowerCase();
  else if (/^Digit\d$/.test(e.code)) k = e.code.slice(5);
  else if (e.code === 'Space') k = 'space';
  else if (e.code === 'NumpadAdd') k = '+';
  else if (e.code === 'NumpadSubtract') k = '-';
  else if (!e.altKey && e.key.length === 1) k = e.key.toLowerCase(); // symbols as the keyboard layout types them (Spanish «+» is not where the US one is)
  else if (e.key.length > 1) k = e.key.toLowerCase(); // Escape, ArrowLeft, F5…
  else k = CODE_KEYS[e.code] ?? e.key.toLowerCase(); // ⌥ changes the character on a Mac: use the US name of the key
  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push('mod');
  if (e.altKey) parts.push('alt');
  // '+' already means Shift+= on most keyboards
  if (e.shiftKey && (k.length > 1 || /[a-z0-9]/.test(k))) parts.push('shift'); // shifted symbols are already their own character
  parts.push(k);
  return parts.join('+');
}

/** The action bound to this key press, if any. */
export function actionFor(e: KeyboardEvent): ActionId | null {
  const c = comboOf(e);
  if (!c) return null;
  const keys = activeKeys();
  for (const id of Object.keys(keys) as ActionId[]) if (keys[id].includes(c)) return id;
  return null;
}

const NAMES: Record<string, string> = {
  space: 'Espacio', arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓', delete: 'Supr', backspace: '⌫',
  escape: 'Esc', home: 'Inicio', end: 'Fin', enter: '↵',
};

/** How a combo reads on screen: ⌥⌘C on a Mac, Ctrl+Alt+C elsewhere. */
export function comboLabel(combo: string): string {
  const parts = combo.split('+');
  // a '+' key leaves an empty part at the end ('mod++')
  const key = combo.endsWith('++') || combo === '+' ? '+' : parts.pop()!;
  const mods = combo.endsWith('++') ? parts.slice(0, -2) : parts;
  const k = NAMES[key] ?? key.toUpperCase();
  if (MAC) return (mods.includes('shift') ? '⇧' : '') + (mods.includes('alt') ? '⌥' : '') + (mods.includes('mod') ? '⌘' : '') + k;
  return [...(mods.includes('mod') ? ['Ctrl'] : []), ...(mods.includes('alt') ? ['Alt'] : []), ...(mods.includes('shift') ? ['Mayús'] : []), k].join('+');
}

/** First key of an action as text (for menus and tooltips), '' if none. */
export function shortcutOf(id: ActionId): string {
  const k = activeKeys()[id][0];
  return k ? comboLabel(k) : '';
}
