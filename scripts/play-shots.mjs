// Phone screenshots for the Google Play listing (9:16, 1236×2196):
//   node scripts/play-shots.mjs path/to/portrait.jpg
// Opens the dev build in a throwaway profile, opens the picture with the «Retrato» shortcut and saves the home
// screen plus a few tool sheets to promo/play/.
import { _electron as electron } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const file = resolve(process.argv[2] ?? '');
if (!existsSync(file)) {
  console.error('Usage: node scripts/play-shots.mjs picture.jpg');
  process.exit(1);
}
const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'promo', 'play');
mkdirSync(OUT, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'leo-play-'));
const app = await electron.launch({ args: [ROOT, `--user-data-dir=${profile}`], cwd: ROOT });
try {
  const page = await app.firstWindow();
  const cdp = await page.context().newCDPSession(page);
  await page.setViewportSize({ width: 412, height: 732 });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 732, deviceScaleFactor: 3, mobile: false });
  const shot = async (name) => {
    await page.waitForTimeout(1200);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
    console.log(`promo/play/${name}.png`);
  };
  const tryDo = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      console.warn(`(skipped: ${what}) ${e.message.split('\n')[0]}`);
    }
  };
  for (let i = 0; i < 40; i++) {
    const lang = page.locator('.lang-opt', { hasText: 'Español' });
    const skip = page.getByText('Saltar', { exact: true });
    if (await lang.count()) await lang.first().click().catch(() => {});
    else if (await skip.count()) await skip.first().click().catch(() => {});
    else if (i > 8) break;
    await page.waitForTimeout(500);
  }
  await shot('1-inicio');
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.home-sc', { hasText: 'Retrato' }).first().click()]);
  await fc.setFiles(file);
  await page.locator('.m-tool[data-tool=makeup]').waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2500);
  await shot('2-retrato');
  const back = async () => {
    const head = page.locator('.m-sheet-head button');
    if (await head.count()) await head.first().click();
    else await page.locator('[data-testid=face-studio] button').first().click();
    await page.waitForTimeout(1000);
  };
  for (const [tool, name] of [['makeup', '3-maquillaje'], ['filters', '4-filtros'], ['effects', '5-efectos'], ['aifx', '6-efectos-ia'], ['text', '7-texto']]) {
    await tryDo(tool, async () => {
      await page.locator(`.m-tool[data-tool=${tool}]`).first().click({ timeout: 5000 });
      await page.waitForTimeout(2500);
      if (tool === 'makeup') {
        await page.getByText('Clean girl', { exact: true }).first().click();
        await page.waitForTimeout(4000);
      }
      if (tool === 'filters' || tool === 'effects') await page.locator('.m-sheet .look').nth(3).click().catch(() => {});
      await shot(name);
      await back();
    });
  }
} finally {
  await app.close();
  rmSync(profile, { recursive: true, force: true });
}
