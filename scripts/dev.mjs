// Development launcher: Leo with your latest local changes (nothing has to be committed or pushed).
//
//   npm start                  → everything: dev server + the web editor on this computer (big screen) + "Leo Dev"
//                                on the phone (if one is plugged in by USB)
//   npm run dev:web            → dev server + the web editor in Chrome, big screen
//   npm run dev:phone          → dev server + "Leo Dev" on the phone (builds and installs it: ~1 min)
//   npm run dev:phone:quick    → reconnects "Leo Dev" when you plug the cable again (no reinstall: a few seconds)
//   npm run dev:desktop        → dev server + the desktop app (Electron) loading it
//   npm run dev:stop           → stops the dev server (and the dev desktop app)
//
// Code changes appear at once everywhere (hot reload). Ctrl+C stops the dev server this script started.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5173;
const URL = `http://localhost:${PORT}/`;
const SDK = process.env.ANDROID_HOME || join(homedir(), 'Library/Android/sdk');
const ADB = join(SDK, 'platform-tools/adb');
const APP_ID = 'app.orion.editor.dev';
const mode = process.argv[2] ?? 'all';

const log = (s) => console.log(`\x1b[36m›\x1b[0m ${s}`);
const up = () => fetch(URL).then((r) => r.ok).catch(() => false);
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', ...opts });

/** Phones plugged in (and authorised) by USB. */
function phones() {
  if (!existsSync(ADB)) return [];
  try {
    return sh(ADB, ['devices'])
      .split('\n')
      .slice(1)
      .map((l) => l.trim().split(/\s+/))
      .filter(([id, state]) => id && state === 'device' && !id.startsWith('emulator-'))
      .map(([id]) => id);
  } catch {
    return [];
  }
}

/** Who is listening on the port (pid + command line), if anyone. */
function listeners() {
  try {
    return sh('lsof', ['-ti', `tcp:${PORT}`, '-sTCP:LISTEN'])
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((pid) => ({ pid: Number(pid), cmd: sh('ps', ['-o', 'command=', '-p', pid]).trim() }));
  } catch {
    return [];
  }
}

/** Is the server on the port this project's own Vite (not one left over from another / renamed folder)? */
const ours = (cmd) => cmd.includes(`${ROOT}/node_modules`);

/** The dev server: reuses this project's if it's running, or starts it here (stopped with Ctrl+C). */
async function server() {
  const busy = listeners();
  if (busy.length && busy.every((l) => ours(l.cmd)) && (await up())) {
    log(`Servidor de desarrollo ya en marcha: ${URL}`);
    return null;
  }
  // something else holds the port: a dev server left over (e.g. started before the folder was renamed). Stop it.
  for (const l of busy) {
    if (!/vite|electron/.test(l.cmd)) throw new Error(`El puerto ${PORT} lo usa otro programa (${l.cmd}). Ciérralo y vuelve a probar.`);
    log(`Paro un servidor viejo que ocupaba el puerto ${PORT}: ${l.cmd}`);
    process.kill(l.pid, 'SIGTERM');
  }
  for (let i = 0; i < 20 && listeners().length; i++) await new Promise((r) => setTimeout(r, 250));
  log('Arrancando el servidor de desarrollo…');
  const child = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'inherit' });
  for (let i = 0; i < 120 && !(await up()); i++) await new Promise((r) => setTimeout(r, 500));
  if (!(await up())) throw new Error('El servidor no arrancó');
  log(`Servidor listo: ${URL}`);
  return child;
}

/** The web editor on this computer, in a big Chrome window (Chrome has the video features Leo needs). */
function openWeb() {
  const chrome = ['/Applications/Google Chrome.app', join(homedir(), 'Applications/Google Chrome.app')].find(existsSync);
  if (chrome) sh('open', ['-na', chrome, '--args', '--new-window', '--window-size=1600,1000', '--window-position=40,40', URL]);
  else sh('open', [URL]);
  log(`Editor web abierto (pantalla grande): ${URL}`);
}

/** "Leo Dev" on the phone: full install (scripts/android-live.mjs) or just reconnect it to this computer. */
function openPhone(quick) {
  const list = phones();
  if (!list.length) {
    log('Ningún móvil conectado por cable: me salto «Leo Dev» (conecta el móvil y usa «npm run dev:phone:quick»).');
    return;
  }
  const serial = list[0];
  if (quick) {
    try {
      sh(ADB, ['-s', serial, 'reverse', `tcp:${PORT}`, `tcp:${PORT}`]);
      sh(ADB, ['-s', serial, 'shell', 'am', 'start', '-n', `${APP_ID}/app.orion.editor.MainActivity`], { stdio: 'ignore' });
      log('«Leo Dev» reconectado y abierto en el móvil.');
      return;
    } catch {
      log('«Leo Dev» no está instalado: lo instalo…');
    }
  }
  log('Instalando «Leo Dev» en el móvil (tarda ~1 min la primera vez)…');
  execFileSync('node', [join(ROOT, 'scripts/android-live.mjs')], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ANDROID_SERIAL: serial } });
}

function openDesktop() {
  log('Abriendo la app de escritorio de desarrollo (Electron)…');
  const child = spawn('npx', ['electron', '.'], { cwd: ROOT, stdio: 'ignore', detached: true, env: { ...process.env, ORION_DEV_URL: URL } });
  child.unref();
}

function stop() {
  let n = 0;
  try {
    const pids = sh('lsof', ['-ti', `tcp:${PORT}`, '-sTCP:LISTEN']).trim().split('\n').filter(Boolean);
    for (const pid of pids) process.kill(Number(pid), 'SIGTERM'), n++;
  } catch {
    /* nothing listening */
  }
  try {
    // the dev desktop app (the installed Leo.app is not touched)
    sh('pkill', ['-f', `${ROOT}/node_modules/electron/dist/Electron.app`]);
    n++;
  } catch {
    /* not running */
  }
  log(n ? 'Parado.' : 'No había nada en marcha.');
}

const MODES = ['all', 'web', 'phone', 'phone-quick', 'desktop', 'stop'];
if (!MODES.includes(mode)) {
  console.error(`Modo desconocido «${mode}». Usa: ${MODES.join(', ')}`);
  process.exit(1);
}
if (mode === 'stop') {
  stop();
  process.exit(0);
}
const child = await server();
if (mode === 'all' || mode === 'web') openWeb();
if (mode === 'all') openPhone(true);
if (mode === 'phone') openPhone(false);
if (mode === 'phone-quick') openPhone(true);
if (mode === 'desktop') openDesktop();
if (child) {
  log('Listo. Los cambios se ven al momento. Ctrl+C para parar el servidor.');
  const quit = () => (child.kill('SIGTERM'), process.exit(0));
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
} else process.exit(0);
