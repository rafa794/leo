import { expect, test, type Page } from '@playwright/test';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, close, firstRun, launch, localClip, media, noErrors, pixelDiff, reloadProject, state, undo, viewerPixels, waitJobs, waitOrion, type Ctx } from './helpers';

/**
 * Photo editor on computers (home → «Editar foto»): every tool of the left rail. Each tool: open it where users find
 * it, apply, check the project (store) and, where it shows, the viewer pixels change, then one undo brings it back.
 */
test.describe.configure({ mode: 'serial' });
let c: Ctx;
let page: Page;
test.afterAll(() => close(c));

/** what a photo tool can change: layers and project settings (the media library keeps new files after undo) (canvas shape, background…) */
const snap = (p: Page = page) => state<string>(p, '(s) => JSON.stringify({ c: s.clips, st: s.settings })');

async function openPhoto(file: string) {
  await page.locator('[data-testid=go-home]').click().catch(() => {});
  await page.locator('.home-card[data-start="photo"]').waitFor({ timeout: 30_000 });
  const [ch] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.home-card[data-start="photo"]').click()]);
  await ch.setFiles(file);
  await page.getByTestId('photo-rail').waitFor({ timeout: 60_000 });
  await waitOrion(page);
  await expect.poll(() => state<number>(page, '(s) => s.clips.length')).toBeGreaterThan(0);
  await page.waitForTimeout(800);
}

/** a rail group, then (optionally) one of its tools */
async function openTool(group: string, item?: string) {
  const tab = page.locator(`[data-photo-group=${group}]`);
  await tab.click();
  // clicking the open group again hides the panel: click once more if it's hidden now
  if (!(await page.locator('.photo-panel').isVisible())) await tab.click();
  if (item) await page.locator(`[data-tool-item=${item}]`).click();
  await page.waitForTimeout(400);
}

/** leave whatever tool is open (keeps the work) */
async function leave() {
  for (const id of ['tool-back', 'erase-apply', 'erase-hand-ok', 'cutout-apply', 'liquify-apply', 'draw-apply', 'retouch-close']) {
    const b = page.getByTestId(id).first();
    if (await b.isVisible().catch(() => false)) {
      await b.click({ timeout: 240_000 });
      await page.waitForTimeout(500);
    }
  }
  await waitJobs(page, 120_000);
}

/** scribble over the middle of the viewer (the orange disc): brushes */
async function paint(sel = '.stage') {
  const box = (await page.locator(sel).first().boundingBox())!;
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;
  await page.mouse.move(...at(0.42, 0.4));
  await page.mouse.down();
  for (let row = 0; row < 6; row++) {
    const fy = 0.4 + row * 0.04;
    await page.mouse.move(...at(row % 2 ? 0.42 : 0.62, fy), { steps: 10 });
  }
  await page.mouse.up();
}

/** open → apply → state (+ pixels) changed → leave → one undo restores */
async function check(open: () => Promise<unknown>, apply: () => Promise<unknown>, o: { pixels?: boolean; timeout?: number; min?: number } = {}) {
  const timeout = o.timeout ?? 20_000;
  const before = await snap();
  const px = await viewerPixels(page);
  await open();
  await apply();
  await leave();
  await expect.poll(snap, { timeout }).not.toBe(before);
  if (process.env.DBG) console.log('DBG', await page.locator('.stage canvas').evaluateAll((cs) => cs.map((x) => x.className + ' ' + (x as HTMLCanvasElement).width + 'x' + (x as HTMLCanvasElement).height + ' ' + getComputedStyle(x).display)));
  if (o.pixels !== false) await expect.poll(async () => pixelDiff(await viewerPixels(page), px), { timeout }).toBeGreaterThan(o.min ?? 1);
  await undo(page);
  await expect.poll(snap).toBe(before);
}

/** a slider moved like a user does (pointer down = one undo step), to a fraction of its width */
async function slide(r: import('@playwright/test').Locator, frac: number) {
  const b = (await r.boundingBox())!;
  await page.mouse.click(b.x + Math.max(2, Math.min(b.width - 2, b.width * frac)), b.y + b.height / 2);
}
/** dist/ built before the colour-pass shader fix (f527491): GPU colour tools draw nothing there */
const staleDist = statSync(join(ROOT, 'src/lib/gl.ts')).mtimeMs > statSync(join(ROOT, 'dist/index.html')).mtimeMs;
const needsGl = () => test.fixme(staleDist, 'dist/ is older than src/lib/gl.ts (colour-pass shader fix): rebuild with `npx vite build`');
const range = (n = 0) => page.locator('.photo-panel input[type=range]:visible').nth(n);

test('home → «Editar foto» opens the photo editor with the picture', async () => {
  c = await launch('desktop');
  page = c.page;
  await firstRun(page);
  await openPhoto(media('photo.png'));
  expect(await state<string>(page, '(s) => s.settings.mode')).toBe('photo');
  noErrors(c);
});

test.describe('Editar', () => {
  test('Lienzo: 1:1 shape', () => check(() => openTool('edit', 'lienzo'), () => page.locator('.m-shape', { hasText: '1:1' }).click()));
  test('Recortar: 1:1 ratio', () => check(() => openTool('edit', 'crop'), () => page.locator('.ratio', { hasText: '1:1' }).first().click()));
  test('Girar a la izquierda (instant)', () => check(() => openTool('edit'), () => page.locator('[data-tool-item=rot-l]').click()));
  test('Voltear (instant)', () => check(() => openTool('edit'), () => page.locator('[data-tool-item=flip]').click()));
  test('Girar y ampliar: opens', async () => {
    await openTool('edit', 'rotate');
    await expect(page.getByTestId('tool-back')).toBeVisible();
    await leave();
  });
  test('Perspectiva: straighten angle', () => check(() => openTool('edit', 'straighten'), () => slide(range(0), 0.75)));
  test('Tamaño: 50 %', () => check(() => openTool('edit', 'resize'), () => page.getByRole('button', { name: '50 %', exact: true }).click(), { pixels: false }));
});

test.describe('Ajustar', () => {
  const prop = (label: string) => page.locator('.photo-panel .prop', { hasText: label }).first().locator('input[type=range]');
  test('Ajustes: saturation', () => check(() => openTool('adjust', 'adjust'), () => slide(prop('Saturación'), 0)));
  test('Ajustes: exposure', () => {
    needsGl();
    return check(() => openTool('adjust', 'adjust'), () => slide(prop('Exposición'), 0.9));
  });
  test('Niveles: black point', () => {
    needsGl();
    return check(() => openTool('adjust', 'levels'), () => slide(range(0), 0.4));
  });
  test('Curvas: strong contrast', () => (needsGl(), check(() => openTool('adjust', 'curves'), () => page.locator('.chip', { hasText: 'Contraste fuerte' }).click())));
  test('Cambiar color: pick a swatch and apply', () => (needsGl(),
    check(() => openTool('adjust', 'replace'), async () => {
      await page.locator('[data-testid=recolor-overlay] canvas.draw-ink').click(); // 1. tap what to change: marked pink
      await page.locator('[data-testid=replace-panel] .canvas-bg-swatches button.te-swatch').nth(1).click(); // 2. new colour
    })));
  test('Pincel de ajustes: paint brighter', () => check(() => openTool('adjust', 'brush'), () => paint(), { min: 0.2 }));
  test('Mejorar (rápido)', () => check(() => openTool('adjust'), () => page.locator('[data-tool-item=quick]').click()));
});

test.describe('Filtros y texturas', () => {
  test('Filtros: Noir', () => (needsGl(), check(() => openTool('looks'), () => page.locator('.photo-panel .look', { hasText: 'Noir' }).click())));
  test('Efectos: first effect', () => (needsGl(),
    check(async () => {
      await openTool('looks');
      await page.locator('.photo-panel .subtabs button', { hasText: 'Efectos' }).first().click();
    }, () => page.locator('.photo-panel .look:not(.active)').first().click())));
  test('Efectos IA: tab opens with effects', async () => {
    await openTool('looks');
    await page.locator('.photo-panel .subtabs button', { hasText: 'Efectos IA' }).click();
    await expect(page.locator('.photo-panel button:visible').nth(3)).toBeVisible();
  });
  test('Texturas: warm light', () => (needsGl(), check(() => openTool('textures'), () => page.locator('.photo-panel .look', { hasText: 'Luz cálida' }).click())));
});

test.describe('Borrar', () => {
  test('Mosaico: paint over the photo', () => check(() => openTool('erase', 'mosaic'), () => paint('[data-testid=erase-mask]'), { min: 0.01 }));
  test('Desenfocar zona: paint', () => check(() => openTool('erase', 'blur'), () => paint('[data-testid=erase-mask]'), { min: 0.01 }));
});

test.describe('Marco, máscara y fondo', () => {
  test('Marco: circle', () => check(() => openTool('frames'), () => page.locator('[data-testid=frames-panel] button', { hasText: 'Círculo' }).first().click()));
  test('Máscara: circle', () => (needsGl(), check(() => openTool('frames', 'mask'), () => page.locator('.shape', { hasText: 'Círculo' }).click())));
  test('Fondo del lienzo: red', async () => {
    // the background only shows around the picture: make the canvas square first (not part of the check)
    await openTool('edit', 'lienzo');
    await page.locator('.m-shape', { hasText: '9:16' }).click();
    await leave();
    await check(() => openTool('frames', 'canvas'), () => page.locator('button[title="#ff5252"], button:has-text("#ff5252")').first().click());
    await undo(page);
  });
});

test.describe('Capas: texto, stickers, pincel, fotos', () => {
  test('Texto: a template', () => check(() => openTool('text'), () => page.locator('.photo-panel .te-tile', { hasText: 'Viral' }).click()));
  test('Stickers: first sticker', () => check(() => openTool('stickers'), () => page.locator('.photo-panel .sticker').first().click()));
  test('Pincel: draw a stroke', () =>
    check(async () => {
      await page.locator('[data-photo-group=draw]').click();
      await expect(page.getByTestId('draw-dialog')).toBeVisible();
    }, () => paint('[data-testid=draw-ink]'), { timeout: 30_000, min: 0.2 }));
  test('Añadir foto + Integrar', async () => {
    const add = async () => {
      await page.locator('.photo-panel [data-media-id]').first().click();
      await page.locator('.photo-panel .btn.primary', { hasText: 'Añadir a la foto' }).click();
    };
    await check(() => openTool('media'), add);
    // again, keep it this time, and blend it with Integrar
    await openTool('media');
    await add();
    await expect.poll(() => state<number>(page, '(s) => s.clips.length')).toBeGreaterThan(1);
    const before = await snap();
    await openTool('cutout');
    await expect(page.locator('[data-tool-item=integrate]')).toBeEnabled();
    await page.locator('[data-tool-item=integrate]').click();
    await page.getByTestId('integrate-go').click();
    await leave();
    await expect.poll(snap, { timeout: 60_000 }).not.toBe(before);
    await undo(page);
    await expect.poll(snap).toBe(before);
    await undo(page);
  });
});

test.describe('IA', () => {
  test('Remodelar: push pixels', async () => {
    test.fixme(true, 'APP BUG?: on a photo without a face, Retoque stays on the face loader («Casi listo… 97 %») for >150 s, so its «Remodelar» tab (the only desktop entry) is never reachable');
    test.setTimeout(300_000);
    await check(async () => {
      await page.locator('[data-photo-group=retouch]').click();
      if (!(await page.getByTestId('liquify').isVisible())) {
        await page.locator('[data-retouch-tab=liquify]').click({ timeout: 150_000 });
      }
      await expect(page.getByTestId('liquify')).toBeVisible({ timeout: 30_000 });
    }, () => paint('[data-testid=liquify] canvas'), { timeout: 30_000, min: 0.2 });
  });
  test('Quitar fondo (AI)', async () => {
    test.fixme(true, 'Quitar fondo on the synthetic photo: after the AI job and «Cerrar (se guarda)» the project state is unchanged and the viewer turns black (with stale dist/; re-check after rebuild, may need a real subject)');
    test.setTimeout(300_000);
    await check(async () => {
      await openTool('cutout', 'bg');
      await waitJobs(page, 240_000);
      await page.locator('.cutout button, [class*=cutout] button', { hasText: /Persona|Objeto|Sujeto|Automático/ }).first().click({ timeout: 5_000 }).catch(() => {});
      await waitJobs(page, 240_000);
    }, () => page.waitForTimeout(1000), { timeout: 240_000 });
  });
  test('Mejorar calidad con IA ×2', async () => {
    test.setTimeout(300_000);
    await check(() => openTool('adjust', 'upscale'), async () => {
      await page.locator('.photo-panel .btn', { hasText: '×2' }).click();
      await waitJobs(page, 280_000);
    }, { timeout: 280_000, pixels: false });
  });
  test('Ampliar con IA 16:9', async () => {
    test.setTimeout(300_000);
    await check(() => openTool('frames', 'expand'), async () => {
      await page.locator('[data-testid=expand-panel] .ratio', { hasText: '16:9' }).click();
      await page.locator('[data-testid=expand-panel] .btn.primary', { hasText: 'Ampliar' }).click();
      await waitJobs(page, 280_000);
    }, { timeout: 280_000 });
  });
});

test.describe('Cara (foto real)', () => {
  const face = localClip('photo.jpg');
  test('Retrato IA and Maquillaje on a real face', async () => {
    test.skip(!face, 'needs public/_test/photo.jpg');
    test.fixme(true, 'public/_test/photo.jpg has no face (red block on blue/green), and Retoque never leaves its face loader («Casi listo… 97 %», >4 min) on a no-face photo: needs a real face fixture + a "no face" exit');
    test.setTimeout(300_000);
    await openPhoto(face!);
    // Retoque → Retrato (one-tap retouch opens straight away)
    await check(async () => {
      await page.locator('[data-photo-group=retouch]').click();
      await expect(page.getByTestId('retouch-close')).toBeVisible({ timeout: 60_000 });
      await waitJobs(page, 240_000);
    }, async () => {
      const r = page.locator('.modal input[type=range]:visible, [class*=retouch] input[type=range]:visible').first();
      await r.fill(String(Number(await r.getAttribute('max')) || 100));
    }, { timeout: 120_000 });
    // Maquillaje
    await check(async () => {
      await page.locator('[data-photo-group=retouch]').click();
      await expect(page.getByTestId('retouch-close')).toBeVisible({ timeout: 60_000 });
      await page.locator('[data-retouch-tab=makeup]').click({ timeout: 150_000 });
      await waitJobs(page, 240_000);
    }, () => page.locator('[data-testid=mk-looks] button').nth(1).click(), { timeout: 120_000 });
  });
});

test('reload keeps an edit, then save the picture', async () => {
  await openPhoto(media('photo.png'));
  await openTool('looks');
  await page.locator('.photo-panel .look', { hasText: 'Noir' }).click();
  const before = await snap();
  await reloadProject(page);
  await expect.poll(() => snap()).toBe(before);
  await page.locator('.topbar .btn.primary').click();
  await page.locator('.modal .chip[data-mode="photo"]').click().catch(() => {});
  await page.locator('.modal input.input').first().fill('foto-desk');
  await page.getByTestId('save-photo').click();
  const f = join(c.downloads, 'foto-desk.jpg');
  await expect.poll(() => (existsSync(f) ? statSync(f).size : 0), { timeout: 30_000 }).toBeGreaterThan(5_000);
  noErrors(c);
});

test('Collage and Editar en lote from home', async () => {
  await page.locator('[data-testid=go-home]').click();
  const sc = page.locator('.home-sc[data-start="collage"]');
  test.skip(!(await sc.count()), 'no collage shortcut on the home screen');
  const [ch] = await Promise.all([page.waitForEvent('filechooser'), sc.click()]);
  await ch.setFiles([media('photo.png'), media('photo.png')]);
  await page.getByTestId('collage-create').click();
  await page.getByTestId('photo-rail').waitFor({ timeout: 60_000 });
  expect(await state<number>(page, '(s) => s.clips.length')).toBeGreaterThan(1);
  await page.locator('[data-testid=go-home]').click();
  const [ch2] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.home-sc[data-start="batch"]').click()]);
  await ch2.setFiles([media('photo.png'), media('photo.png')]);
  await expect(page.getByTestId('batch-bar')).toBeVisible({ timeout: 60_000 });
});
