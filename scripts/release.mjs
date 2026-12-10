// `npm run release` — does the release chores, each one alone or chained: validate → build → publish.
//   npm run release                     → menu in the terminal to pick the steps
//   npm run release -- --mac            → only the local Mac app (release/mac-arm64/Leo.app)
//   npm run release -- --apk-dev        → build "Leo" with the latest code and install it over the phone's app (adb)
//   npm run release -- --apk --publish  → build the release APK and upload it to the GitHub Release
//   npm run release -- --all            → validate + build everything + publish
// Flags: --check --test --e2e --i18n | --mac --apk-dev --apk --aab --desktop --site | --publish
// Presets: --validate (check+test), --build (apk+aab+desktop+site), --all. --list prints the steps.
// Publishing ALWAYS asks for confirmation (you type the version). Signing keys stay in ~/.orion-signing.
import { execSync, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const REPO = 'rafa794/leo';
const JAVA = 'JAVA_HOME=/opt/homebrew/opt/openjdk@21';
const SDK = process.env.ANDROID_HOME || join(homedir(), 'Library/Android/sdk');
const ADB = join(SDK, 'platform-tools/adb');
const PREP = 'node scripts/licenses.mjs && npx vite build && npx cap sync android && cd android';
// Release assets keep version-less names so the website's releases/latest/download/<name> links keep working.
const ASSETS = {
  apk: ['Leo-android.apk'],
  aab: [], // the .aab goes to Google Play, not to the GitHub Release
  desktop: ['Leo-mac-arm64.dmg', 'Leo-mac-x64.dmg', 'Leo-Setup-x64.exe', 'Leo-Setup-arm64.exe', 'Leo-Portable.exe',
    'Leo-linux-x86_64.AppImage', 'Leo-linux-arm64.AppImage', 'Leo-linux-amd64.deb', 'Leo-linux-arm64.deb'],
};

const sh = (cmd) => { console.log(`\n$ ${cmd}`); execSync(cmd, { stdio: 'inherit' }); };
const out = (cmd) => execSync(cmd, { encoding: 'utf8' }).trim();
const gh = (args) => execFileSync('gh', args, { stdio: 'inherit', env: { ...process.env, GH_TOKEN: out('gh auth token -u rafa794') } });
const pkg = () => JSON.parse(readFileSync('package.json', 'utf8'));

function phones() {
  if (!existsSync(ADB)) return [];
  return out(`"${ADB}" devices`).split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter(([id, s]) => id && s === 'device').map(([id]) => id);
}

const STEPS = [
  { id: 'check', group: 'Validar', name: 'Typecheck (tsc)', run: () => sh('npx tsc --noEmit -p .') },
  { id: 'test', group: 'Validar', name: 'Tests unitarios (Vitest)', run: () => sh('npx vitest run') },
  { id: 'e2e', group: 'Validar', name: 'Tests end-to-end (Playwright + Electron, lento)', run: () => sh('npx vite build && npx playwright test') },
  { id: 'i18n', group: 'Validar', name: 'Extraer traducciones e informar de las que faltan', run: () => {
    try { sh('node scripts/i18n-missing.mjs'); } catch (e) { if (e.status !== 2) throw e; warn.push('Faltan traducciones (ver i18n-todo/).'); }
  } },
  { id: 'mac', group: 'Build', name: 'App de Mac en local (sin publicar)', run: () => sh('npm run mac:build') },
  { id: 'apk-dev', group: 'Build', name: 'APK «Leo» (últimos cambios) + instalar en el móvil (adb)', run: () => sh('npm run android:install') },
  { id: 'apk', group: 'Build', name: 'APK de release (firmada)', run: () => sh('npm run android:release') },
  { id: 'aab', group: 'Build', name: 'App bundle .aab (Google Play)', run: () => sh('npm run android:bundle') },
  { id: 'desktop', group: 'Build', name: 'Instaladores Mac + Windows + Linux', run: () => sh('npm run dist:all') },
  { id: 'site', group: 'Build', name: 'Web + sitio (site-dist/)', run: () => sh('npm run site:build') },
  { id: 'publish', group: 'Publicar', name: 'Push + tag + GitHub Release + comprobar leoapp.dev', run: () => publish() },
];
const PRESETS = { validate: ['check', 'test'], build: ['apk', 'aab', 'desktop', 'site'], all: ['check', 'test', 'i18n', 'apk', 'aab', 'desktop', 'site', 'publish'] };
const warn = [];
let rl;
const ask = async (q) => (rl ??= createInterface({ input: process.stdin, output: process.stdout })).question(q);

// ---- version ----
function setVersion(v) {
  const p = readFileSync('package.json', 'utf8');
  writeFileSync('package.json', p.replace(/"version": "[^"]+"/, `"version": "${v}"`));
  if (existsSync('package-lock.json')) {
    const l = JSON.parse(readFileSync('package-lock.json', 'utf8'));
    l.version = v; if (l.packages?.['']) l.packages[''].version = v;
    writeFileSync('package-lock.json', JSON.stringify(l, null, 2) + '\n');
  }
  const g = readFileSync('android/app/build.gradle', 'utf8');
  writeFileSync('android/app/build.gradle', g
    .replace(/versionCode (\d+)/, (_, n) => `versionCode ${+n + 1}`)
    .replace(/versionName "[^"]+"/, `versionName "${v}"`));
  console.log(`› Versión ${v} (package.json + android/app/build.gradle).`);
}

async function chooseVersion() {
  const cur = pkg().version;
  const next = cur.replace(/(\d+)$/, (n) => +n + 1);
  const a = (await ask(`Versión actual ${cur}. ¿Nueva versión? [Enter = ${next}, «=» = dejar ${cur}]: `)).trim();
  if (a === '=') return;
  const v = a || next;
  if (!/^\d+\.\d+\.\d+$/.test(v)) throw new Error(`Versión no válida: ${v}`);
  setVersion(v);
}

// ---- publish ----
let built = [];
async function publish() {
  const v = pkg().version, tag = `v${v}`;
  // (not `out()`: its trim() ate the first line's leading space, so " M android/…" became "ndroid/…")
  const dirty = execSync('git status --porcelain', { encoding: 'utf8' }).split('\n').filter(Boolean).map((l) => l.slice(3));
  const allowed = ['package.json', 'package-lock.json', 'android/app/build.gradle'];
  const others = dirty.filter((f) => !allowed.includes(f));
  if (others.length) throw new Error(`Hay cambios sin commit (${others.slice(0, 5).join(', ')}${others.length > 5 ? '…' : ''}). Haz commit antes de publicar.`);
  const tagExists = !!out(`git tag -l ${tag}`);
  const groups = built.length ? built : ['apk', 'desktop'];
  const files = groups.flatMap((g) => ASSETS[g] || []).map((f) => `release/${f}`).filter(existsSync);
  const notes = `release/notes-${tag}.md`;
  console.log(`\nVoy a publicar ${tag}:`);
  if (dirty.length) console.log(`  • commit «${tag}» con ${dirty.join(', ')}`);
  console.log(`  • git push${tagExists ? '' : ` + tag ${tag}`}  (Cloudflare Pages despliega leoapp.dev solo)`);
  console.log(`  • GitHub Release ${tag} ${tagExists ? '(ya existe: reemplazo los archivos)' : `nueva, notas: ${existsSync(notes) ? notes : 'automáticas (no hay ' + notes + ')'}`}`);
  files.forEach((f) => console.log(`      - ${f}`));
  if (!tagExists && !files.some((f) => f.endsWith(".dmg"))) console.log("  ⚠ Release sin instaladores de escritorio: los botones Mac / Windows / Linux de la web darán 404 hasta la próxima release completa.");
  if ((await ask(`\nEscribe ${v} para confirmar (cualquier otra cosa cancela): `)).trim() !== v) throw new Error('Publicación cancelada.');
  if (dirty.length) sh(`git add ${dirty.join(' ')} && git commit -m "${tag}" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`);
  sh('git push');
  if (!tagExists) { sh(`git tag ${tag}`); sh(`git push origin ${tag}`); }
  const exists = (() => { try { execFileSync('gh', ['release', 'view', tag, '-R', REPO], { stdio: 'ignore', env: { ...process.env, GH_TOKEN: out('gh auth token -u rafa794') } }); return true; } catch { return false; } })();
  if (exists) { if (files.length) gh(['release', 'upload', tag, ...files, '--clobber', '-R', REPO]); }
  else gh(['release', 'create', tag, ...files, '-R', REPO, '--title', `Leo ${v}`, ...(existsSync(notes) ? ['--notes-file', notes] : ['--generate-notes'])]);
  await checkSite();
}

async function checkSite() {
  console.log('\n› Esperando a que Cloudflare Pages despliegue leoapp.dev (máx. 6 min)…');
  for (let i = 0; i < 24; i++) {
    try {
      const html = await (await fetch(`https://leoapp.dev/app/?t=${Date.now()}`)).text();
      const css = html.match(/\/app\/assets\/[^"]+\.css/)?.[0];
      if (css) {
        const type = (await fetch(`https://leoapp.dev${css}`)).headers.get('content-type') || '';
        if (type.includes('text/css') && existsSync('site-dist/app/index.html') && readFileSync('site-dist/app/index.html', 'utf8').includes(css))
          return console.log(`› leoapp.dev OK (${css} → ${type}).`);
        if (!type.includes('text/css')) return warn.push(`¡${css} llega como «${type}», no text/css! Revisa _redirects.`);
        if (!existsSync('site-dist/app/index.html')) return console.log(`› leoapp.dev responde (${css} → text/css).`);
      }
    } catch { /* network hiccup: retry */ }
    await new Promise((r) => setTimeout(r, 15000));
  }
  warn.push('leoapp.dev aún no muestra la versión nueva tras 6 min: míralo en el panel de Cloudflare Pages.');
}

// ---- pick the steps ----
async function menu() {
  const on = new Set();
  for (;;) {
    console.log('\nPasos (escribe números para marcar/desmarcar, «v» validar, «b» build, «t» todo, Enter = empezar, «q» = salir):');
    let g;
    STEPS.forEach((s, i) => { if (s.group !== g) console.log(`  ${(g = s.group)}`); console.log(`   ${on.has(s.id) ? '[x]' : '[ ]'} ${i + 1}. ${s.name}`); });
    const a = (await ask('> ')).trim().toLowerCase();
    if (a === 'q') process.exit(0);
    if (!a) { if (on.size) return [...on]; continue; }
    const preset = { v: 'validate', b: 'build', t: 'all' }[a];
    if (preset) { PRESETS[preset].forEach((id) => on.add(id)); continue; }
    for (const n of a.split(/[\s,]+/)) { const s = STEPS[+n - 1]; if (s) on.has(s.id) ? on.delete(s.id) : on.add(s.id); }
  }
}

const args = process.argv.slice(2).map((a) => a.replace(/^--/, ''));
if (args.includes('list')) { STEPS.forEach((s) => console.log(`--${s.id.padEnd(8)} ${s.name}`)); process.exit(0); }
const unknown = args.filter((a) => !PRESETS[a] && !STEPS.some((s) => s.id === a));
if (unknown.length) { console.error(`Flags desconocidos: ${unknown.join(', ')} (usa --list)`); process.exit(1); }
const picked = new Set(args.length ? args.flatMap((a) => PRESETS[a] || [a]) : await menu());
const run = STEPS.filter((s) => picked.has(s.id));
built = run.map((s) => s.id).filter((id) => ASSETS[id]);

const t0 = Date.now();
try {
  if (picked.has('publish')) await chooseVersion(); // before building, so the builds carry the new version
  for (const s of run) {
    console.log(`\n━━━ ${s.name} ━━━`);
    await s.run();
  }
  console.log(`\n✓ Hecho en ${Math.round((Date.now() - t0) / 60000)} min: ${run.map((s) => s.id).join(', ')}.`);
} catch (e) {
  console.error(`\n✗ ${e.message.split('\n')[0]}`);
  process.exitCode = 1;
} finally {
  warn.forEach((w) => console.log(`⚠ ${w}`));
  rl?.close();
}
