// Bridge between the editor and the Mac app: the menus follow the language picked in Leo.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('orionApp', {
  /** set only by the end-to-end tests (ORION_E2E=1): exposes window.__orion for checking results */
  e2e: process.env.ORION_E2E === '1',
  /** «Descargar desde URL» (yt-dlp in the main process) */
  yt: {
    info: (url) => ipcRenderer.invoke('orion:yt-info', String(url)),
    download: (opts) => ipcRenderer.invoke('orion:yt-download', opts),
    cancel: (job) => ipcRenderer.invoke('orion:yt-cancel', String(job)),
    release: (id) => ipcRenderer.invoke('orion:yt-release', String(id)),
    update: () => ipcRenderer.invoke('orion:yt-update'),
    onProgress: (cb) => {
      const f = (_e, job, p) => cb(String(job), Number(p) || 0);
      ipcRenderer.on('orion:yt-progress', f);
      return () => ipcRenderer.removeListener('orion:yt-progress', f);
    },
  },
  setLanguage: (lang) => ipcRenderer.send('orion:lang', String(lang)),
  /** trackpad twist (macOS): degrees turned since the last call, counter-clockwise positive */
  onRotateGesture: (cb) => {
    const f = (_e, deg) => cb(Number(deg) || 0);
    ipcRenderer.on('orion:rotate', f);
    return () => ipcRenderer.removeListener('orion:rotate', f);
  },
  /** «Dibujar con el móvil»: LAN server for the handwriting font, open while the QR dialog is */
  handRemote: {
    start: (chars) => ipcRenderer.invoke('orion:hand-remote-start', chars),
    setState: (s) => ipcRenderer.send('orion:hand-remote-state', s),
    stop: () => ipcRenderer.send('orion:hand-remote-stop'),
    onCell: (cb) => {
      const f = (_e, ch, strokes) => cb(String(ch), strokes);
      ipcRenderer.on('orion:hand-remote-cell', f);
      return () => ipcRenderer.removeListener('orion:hand-remote-cell', f);
    },
  },
});
