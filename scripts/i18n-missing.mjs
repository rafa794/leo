// Translation helper (no paid AI): lists the Spanish keys that en/fr/pt are missing, and merges them back once filled.
//   node scripts/i18n-missing.mjs          → (re)extracts the keys and writes i18n-todo/{en,fr,pt}.json with the
//                                            missing keys as { "Spanish text": "" } + prints the counts
//   node scripts/i18n-missing.mjs --apply  → copies every non-empty value of i18n-todo/*.json into src/i18n/*.json
//                                            (checks that {0}-style placeholders match) and removes the filled ones
// i18n-todo/ is git-ignored. Fill the files by hand, with a free tool, or ask Claude in a chat to translate them.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';

const LANGS = ['en', 'fr', 'pt'];
const TODO = 'i18n-todo';
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const save = (p, o) => writeFileSync(p, JSON.stringify(o, null, 2) + '\n');
const holes = (s) => (s.match(/\{\d+\}/g) || []).sort().join();

if (process.argv.includes('--apply')) {
  let added = 0, bad = 0;
  for (const l of LANGS) {
    const f = `${TODO}/${l}.json`;
    if (!existsSync(f)) continue;
    const todo = read(f), dict = read(`src/i18n/${l}.json`);
    for (const [k, v] of Object.entries(todo)) {
      if (!v.trim()) continue;
      if (holes(k) !== holes(v)) { console.log(`✗ ${l}: placeholders distintos en «${k}»`); bad++; continue; }
      dict[k] = v; delete todo[k]; added++;
    }
    save(`src/i18n/${l}.json`, Object.fromEntries(Object.entries(dict).sort(([a], [b]) => a.localeCompare(b))));
    Object.keys(todo).length ? save(f, todo) : rmSync(f);
  }
  console.log(`› ${added} traducciones añadidas${bad ? `, ${bad} con errores (siguen en ${TODO}/)` : ''}.`);
  process.exit(bad ? 1 : 0);
}

execFileSync('node', ['scripts/i18n-extract.mjs'], { stdio: 'inherit' });
const keys = read('src/i18n/strings.json');
mkdirSync(TODO, { recursive: true });
let total = 0;
for (const l of LANGS) {
  const dict = read(`src/i18n/${l}.json`);
  const missing = keys.filter((k) => !(k in dict));
  total += missing.length;
  if (missing.length) save(`${TODO}/${l}.json`, Object.fromEntries(missing.map((k) => [k, ''])));
  else rmSync(`${TODO}/${l}.json`, { force: true });
  console.log(`› ${l}: faltan ${missing.length}`);
}
console.log(total ? `› Rellena ${TODO}/*.json y ejecuta «node scripts/i18n-missing.mjs --apply».` : '› Todo traducido.');
process.exitCode = total ? 2 : 0;
