import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localClip } from './helpers';

/**
 * «Portada» on the phone (Dec 2026): any frame of the main track (or a photo) at any shape → the full photo editor
 * (texts, stickers…) → «Hecho» back to the video with the cover saved in it. Throwaway profile, test clips only.
 */
/** public/_test (not in git): this checkout, or the main one when running from a worktree */
const testClip = (name: string) => localClip(name) ?? join(ROOT, 'public/_test', name);
const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const CLIP1 = testClip('clip1.mp4');

let app: ElectronApplication;
let page: Page;
let profile: string;
let downloads: string;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  profile = mkdtempSync(join(tmpdir(), 'orion-test-profile-'));
  downloads = mkdtempSync(join(tmpdir(), 'orion-test-out-'));
  app = await electron.launch({ args: [ROOT, `--user-data-dir=${profile}`], cwd: ROOT });
  await app.evaluate(({ session }, dir) => {
    session.defaultSession.on('will-download', (_e, item) => item.setSavePath(`${dir}/${item.getFilename()}`));
  }, downloads);
  page = await app.firstWindow();
  await page.setViewportSize({ width: 412, height: 900 });
  await page.locator('.wl-skip').click();
  await page.locator('.lang-opt', { hasText: 'Español' }).click();
});

test.afterAll(async () => {
  await app?.close();
  rmSync(profile, { recursive: true, force: true });
  rmSync(downloads, { recursive: true, force: true });
});

test('phone «Portada»: pick a frame and a shape, add a text in the photo editor, «Hecho» saves it into the video', async () => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await expect(page.locator('.m-home')).toBeVisible();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.m-new[data-start="video"]').click()]);
  await chooser.setFiles([CLIP1]);
  await expect(page.locator('.mt-clip')).toHaveCount(1, { timeout: 30_000 });

  // the picker: preview, a strip of the main track, shapes
  await page.locator('.mt-side.cover').click();
  await expect(page.getByTestId('cover-picker')).toBeVisible();
  await expect(page.locator('.cvp-strip-clip')).toHaveCount(1);
  const time = () => page.locator('.cvp-hint').textContent();
  const t0 = await time();
  await page.locator('.cvp-strip').evaluate((el) => (el.scrollLeft = 60));
  await expect.poll(time).not.toBe(t0);
  // always 9:16, no shapes row, nothing drawn on top of the preview
  await expect(page.locator('.cvp-ratios, .cvp-tabs')).toHaveCount(0);
  await expect.poll(() => page.locator('.cvp-stage canvas').evaluate((c: HTMLCanvasElement) => Math.abs(c.width / c.height - 9 / 16) < 0.01)).toBe(true);
  const stage = await page.locator('.cvp-stage canvas').boundingBox();
  const pick = await page.locator('.cvp-pick').boundingBox();
  expect(stage!.y + stage!.height).toBeLessThanOrEqual(pick!.y);
  await expect(page.locator('.cvp-bar button')).toHaveText(['Portada', 'Texto', 'Stickers', 'Añadir foto']);
  // the frame is drawn (not just black)
  await expect
    .poll(() =>
      page.locator('.cvp-stage canvas').evaluate((c: HTMLCanvasElement) => {
        const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        let s = 0;
        for (let i = 0; i < d.length; i += 400) s += d[i] + d[i + 1] + d[i + 2];
        return s;
      }),
    )
    .toBeGreaterThan(0);

  // «Siguiente» → the photo editor, with «Hecho» instead of «Exportar»
  // «Texto» in the bottom bar → the photo editor with the same Texto panel as the video editor already open
  await page.locator('.cvp-bar button', { hasText: 'Texto' }).click();
  await expect(page.getByTestId('cover-done')).toBeVisible({ timeout: 20_000 });
  // phones: «Texto» already adds a text and opens its editor (no «Agregar texto» tile, item 31)
  await page.getByPlaceholder('Escribe aquí').fill('Portada', { timeout: 10_000 });
  await page.getByTestId('cover-done').click();

  // back in the video: same clip, the cover button shows the new cover
  await expect(page.locator('.mt-clip')).toHaveCount(1, { timeout: 20_000 });
  await expect.poll(() => page.locator('.mt-side.cover').evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('data:image/jpeg');

  // the picker now offers the current cover: «Guardar portada» saves a picture
  await page.locator('.mt-side.cover').click();
  await expect(page.locator('.cvp-current')).toBeVisible();
  await page.locator('.cvp-current button', { hasText: 'Guardar portada' }).click();
  await expect.poll(() => readdirSync(downloads).filter((f) => f.startsWith('Portada') && f.endsWith('.png')).length).toBe(1);
  await page.locator('.cvp-head .icon-btn').click();
  await expect(page.getByTestId('cover-picker')).toHaveCount(0);

  // the cover is not a project of its own in the list
  await page.locator('.m-top .icon-btn').first().click();
  await expect(page.locator('.m-home')).toBeVisible();
  await expect(page.getByText(/^Portada ·/)).toHaveCount(0);
  expect(errors).toEqual([]);
});

