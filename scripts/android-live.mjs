// `npm run android:live` / `npm run dev:phone`: builds "Leo" with the current code (bundled, signed with the release
// key) and installs it over the app on the USB phone. There is only ONE app (app.orion.editor): no separate
// "Leo Dev" and no live reload from the dev server, so the phone always has the newest build and works off the cable.
import { execSync } from 'node:child_process';
execSync('npm run android:install', { stdio: 'inherit', env: process.env });
console.log('\n✓ «Leo» con los últimos cambios instalado en el móvil.');
