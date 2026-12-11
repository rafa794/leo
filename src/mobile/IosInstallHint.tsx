import { useState } from 'react';
import { Share, X } from 'lucide-react';

const KEY = 'orion.iosHintClosed';

/** iPhone / iPad Safari, not yet added to the home screen (the web version is how Leo runs on iOS). */
function wanted() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
  return ios && !standalone && !localStorage.getItem(KEY);
}

/**
 * On iPhone Leo is the web version. Added to the home screen it opens full screen with its own icon, and Safari
 * doesn't clear its saved projects after a few days without use (it may for plain websites).
 */
export default function IosInstallHint() {
  const [show, setShow] = useState(wanted);
  if (!show) return null;
  const close = () => {
    localStorage.setItem(KEY, '1');
    setShow(false);
  };
  return (
    <div className="ios-hint" role="note">
      <Share size={18} />
      <span>
        Para usar Leo como una app, pulsa <b>Compartir</b> y luego <b>Añadir a pantalla de inicio</b>. Se abrirá a pantalla
        completa y tus proyectos no se borrarán.
      </span>
      <button className="icon-btn" title="Cerrar" onClick={close}>
        <X size={16} />
      </button>
    </div>
  );
}
