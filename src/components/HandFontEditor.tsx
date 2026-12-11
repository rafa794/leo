import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, Check, ChevronLeft, ChevronRight, Download, Eraser, ImagePlus, Plus, Undo2, X } from 'lucide-react';
import Range from './Range';
import { ALL_CELLS, GUIDE, MARKS, MAX_VARIANTS, OPTIONAL, REQUIRED, type Glyph } from '../lib/handFontCore';
import { buildAndRegister, doneCount, downloadTemplate, emptyData, freeName, loadData, readSheet, saveHandFont, useHandFonts, type HandData, type Stroke } from '../lib/handFont';
import { FONTS } from '../lib/fonts';
import { applyRemoteCell, handRemote, qrPath, webHandRemote } from '../lib/handRemote';
import { isNative } from '../lib/platform';
import { useEditor } from '../store/editor';
import type { TextClip } from '../types';

/**
 * «Crear con tu letra»: full-screen editor for a hand-made font. «Dibujar»: a grid with one box per character, tap
 * one to draw it big (1–3 versions); «Foto de una hoja»: print the template, write on it, take a photo. Leaving keeps
 * the work (no «Aplicar»): ✕ saves what's drawn, ✓ saves and uses the font on the selected text.
 */

const SAMPLE = 'El veloz murciélago hindú comía feliz cardillo y kiwi. 0123456789';
const PREVIEW = (id: string) => `__leo_hand_${id}`;

export function openHandFont(id: string | null) {
  useHandFonts.setState({ editing: id ?? 'new' });
}

/** ✓: the new font goes on the selected text(s) */
const useOnText = (family: string) => {
  const st = useEditor.getState();
  st.checkpoint();
  for (const c of st.clips) if (c.type === 'text' && st.selectedIds.includes(c.id)) st.updateClip(c.id, { style: { ...(c as TextClip).style, fontFamily: family } }, false);
};

export default function HandFontHost({ onUse = useOnText }: { onUse?: (family: string) => void }) {
  const editing = useHandFonts((s) => s.editing);
  if (!editing) return null;
  return createPortal(<Editor key={editing} id={editing === 'new' ? null : editing} onUse={onUse} />, document.body);
}

const close = () => useHandFonts.setState({ editing: null });
const has = (d: HandData, ch: string) => (d.cells[ch]?.drawn ?? []).some((v) => v.length) || !!d.cells[ch]?.photo?.length;

function Editor({ id, onUse }: { id: string | null; onUse?: (family: string) => void }) {
  const existing = useHandFonts((s) => s.list.find((f) => f.id === id));
  const [data, setData] = useState<HandData | null>(id ? null : emptyData());
  const [name, setName] = useState(existing?.name ?? freeName('Mi letra', undefined, FONTS.map((f) => f.family)));
  const [tab, setTab] = useState<'draw' | 'photo'>('draw');
  const [cur, setCur] = useState<string | null>(null);
  const [phone, setPhone] = useState(false);
  const tmpId = useMemo(() => id ?? Math.random().toString(36).slice(2, 8), [id]);
  useEffect(() => {
    if (id) void loadData(id).then(setData);
  }, [id]);
  // live preview: rebuild the font a moment after each change
  const [ver, setVer] = useState(0);
  useEffect(() => {
    if (!data) return;
    const t = setTimeout(() => {
      try {
        buildAndRegister(PREVIEW(tmpId), data);
        setVer((v) => v + 1);
      } catch {
        /* nothing drawn yet */
      }
    }, 350);
    return () => clearTimeout(t);
  }, [data, tmpId]);

  const total = data ? doneCount(data, ALL_CELLS) : 0;
  const save = async (use: boolean) => {
    if (data && total) {
      const fam = freeName(name, id ?? undefined, FONTS.map((f) => f.family));
      try {
        await saveHandFont(id, fam, data);
      } catch (e) {
        // keep the editor open: closing would lose the drawings
        return useEditor.getState().setStatus(`No se ha podido guardar la fuente: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (use) onUse?.(fam);
    }
    close();
  };
  if (!data) return <div className="hf-screen" />;
  const req = doneCount(data, REQUIRED);
  return (
    <div className="hf-screen" data-testid="handfont">
      <header className="hf-head">
        <button className="icon-btn" title="Cerrar (se guarda lo dibujado)" onClick={() => void save(false)}>
          <X size={22} />
        </button>
        <input className="hf-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} translate="no" aria-label="Nombre de la fuente" />
        <button className="icon-btn hf-ok" title="Guardar y usar" disabled={!total} onClick={() => void save(true)}>
          <Check size={22} />
        </button>
      </header>
      <div className="hf-preview" style={{ fontFamily: `"${PREVIEW(tmpId)}", sans-serif` }} key={ver} translate="no">
        {ALL_CELLS.filter((ch) => has(data, ch) && !MARKS.includes(ch)).join('') || 'Aa'} {SAMPLE}
      </div>
      <div className="hf-tabs">
        <button className={tab === 'draw' ? 'on' : ''} onClick={() => setTab('draw')}>
          Dibujar
        </button>
        <button className={tab === 'photo' ? 'on' : ''} onClick={() => setTab('photo')}>
          Foto de una hoja
        </button>
        {!isNative && (
          <button onClick={() => setPhone(true)} title="Escanea un QR y dibuja las letras con el dedo">
            Dibujar con el móvil
          </button>
        )}
        <span className="hf-count">{`${req} / ${REQUIRED.length}`}</span>
      </div>
      {phone && <PhoneQr data={data} setData={setData} onLetter={setCur} onClose={() => setPhone(false)} />}
      {tab === 'draw' ? (
        cur ? (
          <Pad ch={cur} data={data} setData={setData} onNav={setCur} />
        ) : (
          <Grid data={data} onPick={setCur} />
        )
      ) : (
        <Photo data={data} setData={setData} />
      )}
    </div>
  );
}

/* ---------------- «Dibujar con el móvil» ---------------- */

function PhoneQr({ data, setData, onLetter, onClose }: { data: HandData; setData: (d: HandData) => void; onLetter: (ch: string) => void; onClose: () => void }) {
  // desktop app: LAN server; web version: WebRTC (one bridge per dialog)
  const bridge = useMemo(() => handRemote() ?? (typeof RTCPeerConnection === 'function' ? webHandRemote() : null), []);
  const [url, setUrl] = useState('');
  const [err, setErr] = useState('');
  const [last, setLast] = useState('');
  // the latest data, so letters arriving one after another don't overwrite each other
  const ref = useRef(data);
  ref.current = data;
  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    bridge.start(ALL_CELLS).then(
      (u) => alive && setUrl(u),
      () => alive && setErr(handRemote() ? 'No se pudo abrir la conexión en esta red.' : 'No se pudo preparar la conexión (hace falta internet en este ordenador).'),
    );
    const off = bridge.onCell((ch, strokes) => {
      const nd = applyRemoteCell(ref.current, ch, strokes);
      ref.current = nd;
      setData(nd);
      onLetter(ch);
      setLast(ch);
    });
    return () => {
      alive = false;
      off();
      bridge.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    bridge?.setState({ done: ALL_CELLS.filter((ch) => doneCount(data, [ch])), pen: data.pen });
  }, [data, bridge]);
  const qr = useMemo(() => (url ? qrPath(url) : null), [url]);
  return createPortal(
    <div className="hf-qr-back" onClick={onClose}>
      <div className="hf-qr" onClick={(e) => e.stopPropagation()} data-testid="handfont-qr">
        <header>
          <b>Dibujar con el móvil</b>
          <button className="icon-btn" title="Cerrar" onClick={onClose}>
            <X size={20} />
          </button>
        </header>
        {!bridge ? (
          <p>
            Esta opción necesita la app de Leo para ordenador (Mac, Windows o Linux): el navegador no puede abrir una conexión con tu móvil sin
            pasar por un servidor. También puedes dibujar las letras directamente en la app de Leo para Android.
          </p>
        ) : err ? (
          <p>{err}</p>
        ) : qr ? (
          <>
            <svg className="hf-qr-code" viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges">
              <rect width={qr.size} height={qr.size} fill="#fff" />
              <path d={qr.d} fill="#000" />
            </svg>
            <p>{handRemote() ? 'Escanea el código con la cámara del móvil. Tiene que estar en la misma Wi-Fi que este ordenador. Cada letra que dibujes aparecerá aquí.' : 'Escanea el código con la cámara del móvil. Las letras van directas del móvil a este ordenador; mejor si los dos están en la misma Wi-Fi. Cada letra que dibujes aparecerá aquí.'}</p>
            <code translate="no">{url}</code>
            {last && <p className="hf-qr-last">{`Última letra recibida: «${last}»`}</p>}
            <p className="hf-qr-note">{handRemote() ? 'Nada sale de tu red: la conexión se cierra al cerrar esta ventana.' : 'Tus dibujos no pasan por ningún servidor ni se guardan: la conexión se cierra al cerrar esta ventana.'}</p>
          </>
        ) : (
          <p>Preparando…</p>
        )}
      </div>
    </div>,
    document.body,
  );
}

/* ---------------- grid ---------------- */

function Grid({ data, onPick }: { data: HandData; onPick: (ch: string) => void }) {
  const groups: [string, string[]][] = [
    ['Obligatorias', REQUIRED],
    ['Opcionales', OPTIONAL],
    ['Acentos (se ponen solos sobre á é í ó ú ü)', MARKS],
  ];
  return (
    <div className="hf-grid-wrap">
      {groups.map(([label, chars]) => (
        <section key={label}>
          <h4>{label}</h4>
          <div className="hf-grid">
            {chars.map((ch) => (
              <button key={ch} className={`hf-cell ${has(data, ch) ? 'done' : ''}`} onClick={() => onPick(ch)} translate="no">
                {has(data, ch) ? <Thumb data={data} ch={ch} /> : <span>{ch}</span>}
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

const glyphPath = (g: Glyph) =>
  g.contours
    .map((c) => {
      let s = '';
      for (let i = 0; i < c.length; i += 2) s += `${i ? 'L' : 'M'}${c[i] / 1000} ${GUIDE.base - c[i + 1] / 1000}`;
      return s + 'Z';
    })
    .join('');

function Thumb({ data, ch }: { data: HandData; ch: string }) {
  const c = data.cells[ch];
  const v = c?.drawn?.find((x) => x.length);
  return (
    <svg viewBox="0 0 1 1" className="hf-thumb">
      {v ? (
        v.map((s, i) => <polyline key={i} points={pts(s)} fill="none" stroke="currentColor" strokeWidth={data.pen} strokeLinecap="round" strokeLinejoin="round" />)
      ) : c?.photo?.[0] ? (
        <path d={glyphPath(c.photo[0])} fill="currentColor" fillRule="nonzero" />
      ) : null}
    </svg>
  );
}
const pts = (s: Stroke) => {
  let r = '';
  for (let i = 0; i < s.length; i += 2) r += `${s[i]},${s[i + 1]} `;
  return s.length === 2 ? `${s[0]},${s[1]} ${s[0] + 0.001},${s[1]}` : r;
};

/* ---------------- drawing pad ---------------- */

function Pad({ ch, data, setData, onNav }: { ch: string; data: HandData; setData: (d: HandData) => void; onNav: (ch: string | null) => void }) {
  const cell = data.cells[ch] ?? {};
  const drawn = cell.drawn?.length ? cell.drawn : [[]];
  const [vi, setVi] = useState(0);
  const v = Math.min(vi, drawn.length - 1);
  const strokes = drawn[v];
  const [live, setLive] = useState<Stroke | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const idx = ALL_CELLS.indexOf(ch);

  const setStrokes = (s: Stroke[]) => {
    const nd = drawn.map((x, i) => (i === v ? s : x));
    setData({ ...data, cells: { ...data.cells, [ch]: { ...cell, drawn: nd } } });
  };
  const at = (e: React.PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    return [Math.round(((e.clientX - r.left) / r.height) * 1000) / 1000, Math.round(((e.clientY - r.top) / r.height) * 1000) / 1000];
  };
  // the stroke being drawn lives in a ref (pointer events come faster than renders)
  const cur = useRef<Stroke | null>(null);
  const down = (e: React.PointerEvent) => {
    e.preventDefault();
    try {
      (e.target as Element).setPointerCapture(e.pointerId);
    } catch {
      /* fine */
    }
    cur.current = at(e);
    setLive(cur.current);
  };
  const moveP = (e: React.PointerEvent) => {
    const l = cur.current;
    if (!l) return;
    const [x, y] = at(e);
    const n = l.length;
    if (Math.hypot(x - l[n - 2], y - l[n - 1]) < 0.006) return;
    cur.current = [...l, x, y];
    setLive(cur.current);
  };
  const up = () => {
    const l = cur.current;
    cur.current = null;
    if (l) setStrokes([...strokes, l]);
    setLive(null);
  };
  const go = (d: number) => {
    setVi(0);
    onNav(ALL_CELLS[(idx + d + ALL_CELLS.length) % ALL_CELLS.length]);
  };
  return (
    <div className="hf-pad-wrap">
      <div className="hf-pad-bar">
        <button className="icon-btn" title="Todas las letras" onClick={() => onNav(null)}>
          <ChevronLeft size={20} />
        </button>
        <b translate="no">{ch}</b>
        <div className="hf-vars">
          {drawn.map((_, i) => (
            <button key={i} className={`chip ${i === v ? 'active' : ''}`} onClick={() => setVi(i)}>
              {i + 1}
            </button>
          ))}
          {drawn.length < MAX_VARIANTS && drawn[drawn.length - 1].length > 0 && (
            <button
              className="chip"
              title="Otra versión de esta letra (se alternan al escribir)"
              onClick={() => {
                setData({ ...data, cells: { ...data.cells, [ch]: { ...cell, drawn: [...drawn, []] } } });
                setVi(drawn.length);
              }}
            >
              <Plus size={12} />
            </button>
          )}
        </div>
        <span className="spacer" />
        <button className="icon-btn" title="Deshacer trazo" disabled={!strokes.length} onClick={() => setStrokes(strokes.slice(0, -1))}>
          <Undo2 size={18} />
        </button>
        <button
          className="icon-btn"
          title="Borrar esta versión"
          disabled={!strokes.length && drawn.length < 2}
          onClick={() => {
            const nd = drawn.filter((_, i) => i !== v);
            setData({ ...data, cells: { ...data.cells, [ch]: { ...cell, drawn: nd.length ? nd : [[]], photo: v === 0 ? undefined : cell.photo } } });
            setVi(0);
          }}
        >
          <Eraser size={18} />
        </button>
      </div>
      <div className="hf-pad-row">
        <button className="icon-btn" title="Anterior" onClick={() => go(-1)}>
          <ChevronLeft size={26} />
        </button>
        <svg ref={svg} className="hf-pad" viewBox="0 0 1.25 1" preserveAspectRatio="xMinYMin meet" onPointerDown={down} onPointerMove={moveP} onPointerUp={up} onPointerCancel={up}>
          <text x={0.03} y={0.08} className="hf-ghost">
            {ch}
          </text>
          {[GUIDE.cap, GUIDE.xh, GUIDE.base].map((f) => (
            <line key={f} x1={0} x2={3} y1={f} y2={f} className={f === GUIDE.base ? 'hf-base' : 'hf-guide'} />
          ))}
          {!strokes.length && !live && cell.photo?.[0] && v === 0 && <path d={glyphPath(cell.photo[0])} className="hf-photo" />}
          {[...strokes, ...(live ? [live] : [])].map((s, i) => (
            <polyline key={i} points={pts(s)} fill="none" stroke="currentColor" strokeWidth={data.pen} strokeLinecap="round" strokeLinejoin="round" />
          ))}
        </svg>
        <button className="icon-btn" title="Siguiente" onClick={() => go(1)}>
          <ChevronRight size={26} />
        </button>
      </div>
      <label className="hf-pen">
        <span>Grosor</span>
        <Range min={0.02} max={0.14} step={0.005} value={data.pen} onChange={(e) => setData({ ...data, pen: Number(e.target.value) })} />
      </label>
    </div>
  );
}

/* ---------------- photo ---------------- */

function Photo({ data, setData }: { data: HandData; setData: (d: HandData) => void }) {
  const [msg, setMsg] = useState('');
  const cam = useRef<HTMLInputElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  const read = async (f: File | undefined) => {
    if (!f) return;
    setMsg('Leyendo la hoja…');
    try {
      const got = await readSheet(f);
      if (!got) return setMsg('No encuentro los 4 cuadrados negros de las esquinas. Haz la foto de frente, con toda la hoja dentro y buena luz.');
      const cells = { ...data.cells };
      for (const [ch, g] of Object.entries(got)) cells[ch] = { ...cells[ch], photo: [g] };
      setData({ ...data, cells });
      setMsg(`${Object.keys(got).length} caracteres leídos. Revísalos en «Dibujar»: puedes repasar cualquiera a mano.`);
    } catch {
      setMsg('No he podido leer esa foto.');
    }
  };
  return (
    <div className="hf-photo-tab">
      <ol>
        <li>Descarga la plantilla e imprímela (o cópiala a mano en un folio, con los 4 cuadrados negros en las esquinas).</li>
        <li>Escribe cada carácter dentro de su caja con bolígrafo o rotulador negro, apoyado en la línea de abajo.</li>
        <li>Haz una foto de frente con toda la hoja dentro. Leo la endereza y recorta cada caja sola.</li>
      </ol>
      <div className="hf-photo-btns">
        <button className="icon-btn hf-big" onClick={() => void downloadTemplate().then((r) => setMsg(`Plantilla guardada en ${r.where}.`))}>
          <Download size={22} />
          <span>Plantilla</span>
        </button>
        <button className="icon-btn hf-big" onClick={() => cam.current?.click()}>
          <Camera size={22} />
          <span>Hacer foto</span>
        </button>
        <button className="icon-btn hf-big" onClick={() => pick.current?.click()}>
          <ImagePlus size={22} />
          <span>Elegir foto</span>
        </button>
      </div>
      <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void read(e.target.files?.[0]).then(() => (e.target.value = ''))} />
      <input ref={pick} type="file" accept="image/*" hidden onChange={(e) => void read(e.target.files?.[0]).then(() => (e.target.value = ''))} />
      {msg && <p className="hf-msg">{msg}</p>}
    </div>
  );
}
