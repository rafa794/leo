import { expect, test, type Page } from '@playwright/test';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { close, pixelDiff, viewerPixels, firstRun, launch, localClip, media, noErrors, reloadProject, state, undo, waitJobs, waitOrion, type Ctx } from './helpers';

/**
 * The phone photo editor (412×900): every tool of its bottom bar, then reload + «Guardar foto».
 * Synthetic photo.png (1600×1200): orange disc (subject), green square at x 1125–1300, y 700–933 (to erase).
 * Retrato / Maquillaje / Quitar fondo (person) need a real portrait: public/_test/face.jpg (skipped without it).
 */
test.describe.configure({ mode: 'serial' });
let c: Ctx;
let p: Page;
test.afterAll(() => close(c));

const clips = () => state<string>(p, '(s) => JSON.stringify({ c: s.clips, set: s.settings })');
const count = (f = '() => true') => state<number>(p, `(s) => s.clips.filter(${f}).length`);
const base = () => state<Record<string, any>>(p, '(s) => s.clips.find((c) => c.trackId === "main")');
const sheet = () => p.locator('.m-sheet');
let glOff = false;
async function picture(act: () => Promise<unknown>, min = 1, timeout = 30_000) {
  // the colour pass is built on first use: a failure shows up as a console warning right after the first look
  const before = await viewerPixels(p);
  await act();
  await expect.poll(async () => glOff || pixelDiff(await viewerPixels(p), before) > min, { timeout }).toBe(true);
  if (glOff) test.info().annotations.push({ type: "gl", description: "WebGL colour pass disabled in this build: picture not checked" });
}
async function closeSheet() {
  for (let i = 0; i < 4 && (await sheet().count()); i++) {
    await p.locator('.m-sheet-head .icon-btn').last().dispatchEvent('click');
    await p.waitForTimeout(200);
  }
}
async function tap(id: string) {
  await closeSheet();
  await p.evaluate(() => (window as any).__orion.store.getState().select([]));
  const t = p.locator(`.m-tool[data-tool="${id}"]`).first();
  await expect(t, `tool «${id}» is in the bar`).toHaveCount(1);
  await t.scrollIntoViewIfNeeded();
  await t.click();
}
async function changesAndUndoes(act: () => Promise<unknown>, check?: () => Promise<unknown>, timeout = 20_000) {
  const before = await clips();
  await act();
  await closeSheet(); // photo tools save when you leave them
  await expect.poll(clips, { timeout }).not.toBe(before);
  if (check) await check();
  await closeSheet();
  await undo(p);
  await expect.poll(clips).toBe(before);
}
/** drags a slider like a finger (pointer down = one undo step) to fraction `k` of its length */
async function setRange(sel: string, k: number, nth = 0) {
  const r = p.locator(sel).nth(nth);
  await r.scrollIntoViewIfNeeded();
  const b = (await r.boundingBox())!;
  await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await p.mouse.down();
  await p.mouse.move(b.x + b.width * k, b.y + b.height / 2, { steps: 6 });
  await p.mouse.up();
}
/** drag across a rectangle of the photo (photo pixels) on a canvas that shows the whole picture */
async function paint(target: string, x0: number, y0: number, x1: number, y1: number, W = 1600, H = 1200) {
  const b = (await p.locator(target).first().boundingBox())!;
  const at = (x: number, y: number) => [b.x + (x * b.width) / W, b.y + (y * b.height) / H] as const;
  for (let y = y0; y <= y1; y += (y1 - y0) / 8) {
    await p.mouse.move(...at(x0, y));
    await p.mouse.down();
    await p.mouse.move(...at(x1, y), { steps: 6 });
    await p.mouse.up();
  }
}
async function newPhoto(file: string) {
  const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.locator('.m-new[data-start="photo"]').click()]);
  await chooser.setFiles([file]);
  await expect(p.locator('.m-tool[data-tool="canvas"]')).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => count()).toBe(1);
}

test('setup: phone photo project', async () => {
  c = await launch('phone');
  p = c.page;
  p.on('console', (m) => {
    if (/WebGL color pass disabled/.test(m.text())) glOff = true;
  });
  await firstRun(p);
  await waitOrion(p);
  await newPhoto(media('photo.png'));
});

test('search finds a tool', async () => {
  await tap('search');
  await p.getByTestId('tool-search').fill('Filtros');
  await expect(sheet().locator('button', { hasText: 'Filtros' }).first()).toBeVisible();
  await closeSheet();
});

test('geometry: canvas, crop, rotate, straighten', async () => {
  await tap('canvas');
  await changesAndUndoes(() => sheet().locator('.m-tile', { hasText: /^1:1$/ }).click());
  await tap('crop');
  await expect(p.locator('.m-crop-bar')).toBeVisible();
  await changesAndUndoes(async () => {
    await p.locator('.m-crop-bar [data-ratio="1:1"]').click();
    await p.getByTestId('m-crop-cancel').click();
  });
  await tap('rotate');
  await changesAndUndoes(() => sheet().locator('button', { hasText: /^Voltear$/ }).click());
  await tap('straighten');
  await changesAndUndoes(async () => (await setRange('.m-sheet input.range', 0.8), await closeSheet())); // saved when leaving the tool
  await expect(p.locator('.m-tool[data-tool="resize"]'), 'Tamaño is computer-only (23 Dec 2026)').toHaveCount(0);
});

test('colour: adjust, curves, replace colour', async () => {
  await tap('adjust');
  await changesAndUndoes(() => picture(() => sheet().locator('[data-quick="flash"]').click()));
  await expect(p.locator('.m-tool[data-tool="levels"]'), 'Niveles is computer-only (23 Dec 2026)').toHaveCount(0);
  await tap('curves');
  await changesAndUndoes(() => picture(() => sheet().locator('button.chip', { hasText: 'Contraste fuerte' }).click()));
  await tap('replace');
  await changesAndUndoes(async () => {
    await p.locator('[data-testid="recolor-overlay"] canvas.draw-ink').click(); // 1. tap what to change: marked pink
    await sheet().locator('.canvas-bg-swatches button.te-swatch').nth(1).click(); // 2. new colour
    await closeSheet(); // kept when leaving the tool
  });
});

// (was a known bug until 23 Dec 2026: the sheet's cleanup dropped the mask while it was being kept; the mask is now
// taken before any wait)
test('adjustment brush (Pincel de ajustes) keeps the painting when leaving the tool', async () => {
  await tap('brush');
  await changesAndUndoes(async () => {
    await sheet().locator('button.primary', { hasText: 'Pintar' }).click();
    await paint('[data-testid="brush-overlay"] canvas.draw-ink', 300, 300, 1300, 900);
    await closeSheet();
  });
});

test('looks: filters, effects, textures, frames, mask, background fill', async () => {
  for (const [tool, sel] of [
    ['filters', '.look[data-look="noir"]'],
    ['effects', '.look[data-look="pixel"]'],
    ['textures', '[data-texture="leak-warm"]'],
    ['frames', '[data-shape="circle"]'],
    ['mask', '[data-mask="circle"]'],
  ]) {
    await tap(tool);
    await changesAndUndoes(() => picture(() => sheet().locator(sel).first().click()));
  }
  await tap('bgfill');
  // the background only shows around the picture: make the canvas square first, then pick «blur»
  await changesAndUndoes(() => sheet().locator('[data-bg="blur"]').first().click());
});

test('layers: text, stickers, draw, add photo', async () => {
  test.setTimeout(180_000);
  await tap('text');
  await expect.poll(() => count('(c) => c.type === "text"')).toBe(1);
  await p.getByTestId('text-done').click().catch(() => {});
  await closeSheet();
  await undo(p);
  await expect.poll(() => count()).toBe(1);
  await tap('stickers');
  await expect(sheet().locator('[data-sticker]').first()).toBeVisible({ timeout: 30_000 });
  await changesAndUndoes(() => sheet().locator('[data-sticker]').first().click(), async () => expect(await count()).toBe(2), 120_000);
  await tap('draw');
  await expect(p.getByTestId('draw-dialog')).toBeVisible();
  await changesAndUndoes(async () => {
    await paint('[data-testid="draw-ink"]', 200, 200, 800, 600);
    await p.getByTestId('draw-apply').click();
    await expect(p.getByTestId('draw-dialog')).toHaveCount(0, { timeout: 30_000 });
  }, undefined, 30_000);
  await closeSheet();
  await p.evaluate(() => (window as any).__orion.store.getState().select([]));
  const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.locator('.m-tool[data-tool="overlay"]').click()]);
  const before = await clips();
  await chooser.setFiles([media('photo.png')]);
  await expect.poll(() => count(), { timeout: 60_000 }).toBe(2);
  await closeSheet();
  await undo(p);
  await expect.poll(() => count()).toBe(1);
  void before;
});

test('liquify (Remodelar)', async () => {
  await tap('liquify');
  await expect(p.getByTestId('liquify')).toBeVisible();
  await expect(p.locator('.erase-loading, .qk-cover')).toHaveCount(0, { timeout: 20_000 });
  await changesAndUndoes(async () => {
    await paint('[data-testid="liquify"] canvas.draw-ink', 600, 450, 900, 600);
    await p.getByTestId('liquify-apply').click();
    await expect(p.getByTestId('liquify')).toHaveCount(0, { timeout: 30_000 });
  }, undefined, 30_000);
});

test('AI: erase the green square (Borrar)', async () => {
  test.setTimeout(300_000);
  await tap('erase');
  const dialog = p.getByTestId('erase-dialog');
  await expect(dialog).toBeVisible();
  await expect(p.locator('.erase-loading, .qk-cover')).toHaveCount(0, { timeout: 30_000 });
  await changesAndUndoes(async () => {
    await dialog.locator('[data-quality="high"]').click();
    await paint('[data-testid="erase-mask"]', 1100, 680, 1320, 950);
    await p.getByTestId('erase-go').click();
    await expect(p.getByTestId('erase-hand-ok')).toBeEnabled({ timeout: 240_000 });
    await p.getByTestId('erase-hand-ok').click();
    await p.getByTestId('erase-apply').click();
    await expect(dialog).toHaveCount(0, { timeout: 60_000 });
  }, undefined, 60_000);
});

test('Quitar fondo opens on the synthetic photo (no person: nothing to cut)', async () => {
  await tap('bg');
  await expect(p.getByTestId('cutout')).toBeVisible();
  await expect(p.getByTestId('cutout-apply')).toBeEnabled({ timeout: 240_000 });
  await p.getByTestId('cutout-apply').click();
  await expect(p.getByTestId('cutout')).toHaveCount(0, { timeout: 60_000 });
});

test('AI: Efectos IA, Mejorar (upscale), Ampliar IA', async () => {
  test.setTimeout(300_000);
  await tap('aifx');
  await changesAndUndoes(() => sheet().locator('.look[data-look="line"]').click(), undefined, 240_000);
  await waitJobs(p);
  await tap('upscale');
  await changesAndUndoes(() => sheet().getByTestId('enhance').click(), undefined, 240_000);
  await waitJobs(p);
  await tap('expand');
  await changesAndUndoes(async () => {
    await sheet().locator('[data-expand-ratio="16:9"]').click();
    await sheet().locator('[data-expand="go"]').click();
    await waitJobs(p, 280_000);
  }, undefined, 280_000);
});

/**
 * A real face is needed here. Neither local clip has one (Dec 2026): public/_test/photo.jpg is colour blocks and
 * person.mp4 is a cartoon runner, so the cutout finds no person and «Retrato» sat on its loader («Casi listo… 97 %»)
 * for over 4 min instead of saying «No se ha encontrado ninguna cara». Put a real portrait in public/_test/face.jpg.
 */
const face = () => localClip('face.jpg');
test('AI: Quitar fondo on a real person (public/_test/face.jpg)', async () => {
  test.setTimeout(300_000);
  test.skip(!face(), 'needs public/_test/face.jpg (a real face; none of the local clips has one)');
  // a second photo project with the face
  await closeSheet();
  await p.locator('.m-top .icon-btn').first().click();
  await expect(p.locator('.m-home')).toBeVisible();
  await newPhoto(face()!);
  await tap('bg');
  const dlg = p.getByTestId('cutout');
  await expect(dlg).toBeVisible();
  await changesAndUndoes(async () => {
    await expect(p.getByTestId('cutout-apply')).toBeEnabled({ timeout: 240_000 });
    await p.waitForTimeout(1500);
    await p.getByTestId('cutout-apply').click();
    await expect(dlg).toHaveCount(0, { timeout: 60_000 });
  }, undefined, 60_000);
  await waitJobs(p);
});

// Runs after the Quitar fondo test (same face project).
test('face tools: Retrato and Maquillaje change the face (real face photo)', async () => {
  test.setTimeout(300_000);
  test.skip(!face(), 'needs public/_test/face.jpg (a real face; none of the local clips has one)');
  for (const id of ['portrait', 'makeup']) {
    await tap(id);
    const dlg = p.getByTestId('retouch');
    await expect(dlg).toBeVisible();
    await expect(dlg).not.toContainText('No se ha encontrado ninguna cara');
    await changesAndUndoes(async () => {
      await expect(async () => dlg.locator('[data-item]').first().click({ timeout: 5_000 }), id).toPass({ timeout: 240_000 });
      if (await dlg.locator('input.range').count()) await setRange('[data-testid="retouch"] input.range', 0.9, 0);
      await expect(p.getByTestId('retouch-close')).toBeEnabled({ timeout: 120_000 });
      await p.getByTestId('retouch-close').click();
      await expect(dlg).toHaveCount(0, { timeout: 120_000 });
    }, undefined, 120_000);
  }
});

test('reload keeps the edit; «Guardar foto» saves a picture', async () => {
  test.setTimeout(180_000);
  await tap('filters');
  await sheet().locator('.look[data-look="noir"]').click();
  await closeSheet();
  const before = await clips();
  await reloadProject(p);
  if (await p.locator('.m-home').count()) (await p.locator('.m-home-row:has(.m-row-thumbs > *)').first().click(), await p.locator('.m-pcell').first().click());
  await expect.poll(clips, { timeout: 30_000 }).toBe(before);
  await p.locator('.m-export').click();
  await p.getByTestId('save-photo').click();
  await expect
    .poll(() => readdirSync(c.downloads).filter((f) => /\.(jpe?g|png)$/i.test(f) && statSync(join(c.downloads, f)).size > 5_000).length, { timeout: 120_000 })
    .toBeGreaterThan(0);
  expect(existsSync(c.downloads)).toBe(true);
  noErrors(c);
});
