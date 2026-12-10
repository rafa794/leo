import { useEffect, useRef, useState } from 'react';
import { Circle, Square } from 'lucide-react';
import Modal from './Modal';
import { importFiles } from '../lib/importFiles';

/** «Grabar vídeo»: records the webcam + microphone (getUserMedia + MediaRecorder) and imports it as media. Local only. */
export default function RecordVideoDialog({ onClose }: { onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const [error, setError] = useState('');
  const [recording, setRecording] = useState(false);
  const [secs, setSecs] = useState(0);

  useEffect(() => {
    let alive = true;
    navigator.mediaDevices
      ?.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: true })
      .then((s) => {
        if (!alive) return s.getTracks().forEach((t) => t.stop());
        streamRef.current = s;
        if (videoRef.current) videoRef.current.srcObject = s;
      })
      .catch(() => setError('No se pudo usar la cámara. Revisa los permisos de cámara y micrófono.'));
    return () => {
      alive = false;
      recRef.current?.state === 'recording' && recRef.current.stop();
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  useEffect(() => {
    if (!recording) return;
    const t0 = Date.now();
    const id = setInterval(() => setSecs(Math.floor((Date.now() - t0) / 1000)), 250);
    return () => clearInterval(id);
  }, [recording]);

  const start = () => {
    const s = streamRef.current;
    if (!s) return;
    const types = ['video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
    const mimeType = types.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
    const rec = new MediaRecorder(s, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      const type = rec.mimeType || 'video/webm';
      const ext = type.includes('mp4') ? 'mp4' : 'webm';
      const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
      const file = new File(chunks, `Grabación ${stamp}.${ext}`, { type });
      onClose();
      if (chunks.length) importFiles([file]);
    };
    recRef.current = rec;
    rec.start(1000);
    setSecs(0);
    setRecording(true);
  };

  const mm = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  return (
    <Modal onClose={onClose} canClose={!recording} title="Grabar vídeo" style={{ width: 560 }}>
      {error ? (
        <p className="hint">{error}</p>
      ) : (
        <video ref={videoRef} autoPlay muted playsInline style={{ width: '100%', borderRadius: 8, background: '#000', transform: 'scaleX(-1)' }} />
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12 }}>
        {recording && <span style={{ color: 'var(--danger, #ef4444)', fontVariantNumeric: 'tabular-nums' }}>● {mm}</span>}
        <span className="spacer" style={{ flex: 1 }} />
        {recording ? (
          <button className="btn primary" onClick={() => recRef.current?.stop()}>
            <Square size={14} /> Detener y añadir
          </button>
        ) : (
          <button className="btn primary" disabled={!!error} onClick={start}>
            <Circle size={14} /> Grabar
          </button>
        )}
      </div>
    </Modal>
  );
}
