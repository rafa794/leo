// `npm run android:install`: installs release/Leo-android.apk on every connected phone / emulator (USB or wireless adb).
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

const adb = process.env.ANDROID_HOME ? join(process.env.ANDROID_HOME, 'platform-tools/adb') : join(homedir(), 'Library/Android/sdk/platform-tools/adb');
const devices = execFileSync(adb, ['devices'], { encoding: 'utf8' })
  .split('\n')
  .slice(1)
  .map((l) => l.trim().split(/\s+/))
  .filter(([id, state]) => id && state === 'device')
  .map(([id]) => id);
if (!devices.length) {
  console.error('› No hay ningún móvil ni emulador conectado (conéctalo por USB o con "adb connect"). La APK está en release/Leo-android.apk');
  process.exit(1);
}
for (const id of devices) {
  console.log(`› Instalando en ${id}…`);
  execFileSync(adb, ['-s', id, 'install', '-r', 'release/Leo-android.apk'], { stdio: 'inherit' });
}
