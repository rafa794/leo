import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localClip } from './helpers';

/**
 * End-to-end checks of the real app (built `dist/`), in a temporary profile that is deleted
 * afterwards — never your own projects. Uses the small test clips in public/_test.
 */
/** public/_test (not in git): this checkout, or the main one when running from a worktree */
const testClip = (name: string) => localClip(name) ?? join(ROOT, 'public/_test', name);
const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const CLIP1 = testClip('clip1.mp4');
const CLIP2 = testClip('clip2.mp4');

let app: ElectronApplication;
let page: Page;
let profile: string;
let downloads: string;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  profile = mkdtempSync(join(tmpdir(), 'orion-test-profile-'));
  downloads = mkdtempSync(join(tmpdir(), 'orion-test-out-'));
  // ORION_APP=release/mac-arm64/Leo.app/Contents/MacOS/Leo tests the packaged app instead of the dev build
  const packaged = process.env.ORION_APP;
  app = await electron.launch(
    packaged ? { executablePath: resolve(ROOT, packaged), args: [`--user-data-dir=${profile}`], env: { ...process.env, ORION_E2E: '1' } as Record<string, string> } : { args: [ROOT, `--user-data-dir=${profile}`], cwd: ROOT, env: { ...process.env, ORION_E2E: '1' } as Record<string, string> },
  );
  // exported videos go to a temp folder instead of a save dialog
  await app.evaluate(({ session }, dir) => {
    session.defaultSession.on('will-download', (_e, item) => item.setSavePath(`${dir}/${item.getFilename()}`));
  }, downloads);
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForSelector('.topbar');
});

test.afterAll(async () => {
  await app?.close();
  rmSync(profile, { recursive: true, force: true });
  rmSync(downloads, { recursive: true, force: true });
});

const clips = () => page.locator('.tl-clip');
const tab = (name: string) => page.locator('.main-tabs button', { hasText: new RegExp(`^${name}$`) });

test('first launch shows the welcome, then asks for the language', async () => {
  await page.locator('.wl-skip').click();
  await expect(page.locator('.lang-screen.first')).toBeVisible();
  await expect(page.locator('.lang-opt')).toHaveCount(4);
  await page.locator('.lang-opt', { hasText: 'Español' }).click();
  await expect(page.locator('.lang-screen')).toHaveCount(0);
  // then the start screen, outside the editors: video or photo
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page.locator('.home-card')).toHaveCount(2);
  await page.locator('.home-card[data-start="video"]').click();
  await expect(page.getByTestId('home')).toHaveCount(0);
});

test('starts with an empty editor and no errors', async () => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await expect(page.locator('.topbar')).toBeVisible();
  await expect(clips()).toHaveCount(0);
  await expect(page.getByText('Importar', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('imports two videos into the media panel', async () => {
  await page.locator('.panel-body input[type=file]').first().setInputFiles([CLIP1, CLIP2]);
  await expect(page.locator('[data-media-id]')).toHaveCount(2, { timeout: 30_000 });
});

test('adds them to the timeline', async () => {
  await page.locator('[data-media-id]').nth(0).dblclick();
  await page.locator('[data-media-id]').nth(1).dblclick();
  await expect(clips()).toHaveCount(2);
});

test('selecting a clip opens its properties with every tab', async () => {
  await clips().first().click({ position: { x: 30, y: 30 } });
  await expect(page.locator('.panel.right .title-main')).toHaveText(/clip1/);
  for (const name of ['Vídeo', 'Audio', 'Velocidad', 'Filtros', 'Efectos', 'Animación', 'Ajustar']) {
    await tab(name).click();
    await expect(tab(name)).toHaveClass(/active/);
  }
});

test('color sliders change the value', async () => {
  await tab('Ajustar').click();
  const slider = page.locator('.panel.right input.range.tone-saturation').first();
  await expect(slider).toBeVisible();
  await slider.focus();
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight');
  const v = Number(await slider.inputValue());
  expect(v).toBeGreaterThan(0);
});

test('«Seguimiento de cámara»: draw a box on a frame, the clip gets zoom + position keyframes, «Quitar» removes them', async () => {
  await clips().first().click({ position: { x: 30, y: 30 } });
  await tab('Vídeo').click();
  const panel = page.getByTestId('vt-follow');
  await panel.scrollIntoViewIfNeeded();
  await panel.locator('[data-follow="box"]').click();
  const frame = panel.locator('.vt-follow-frame');
  await expect(frame).toHaveAttribute('style', /url\("?data:image/, { timeout: 30_000 });
  const b = (await frame.boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.35, b.y + b.height * 0.35);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.65, { steps: 5 });
  await page.mouse.up();
  await panel.getByTestId('follow-go').click();
  await expect(panel.getByText('Quitar', { exact: true })).toBeVisible({ timeout: 90_000 });
  expect(await clips().first().locator('.kf').count()).toBeGreaterThan(1);
  await panel.getByText('Quitar', { exact: true }).click();
  await expect(panel.getByText('Quitar', { exact: true })).toHaveCount(0);
});

/** A tiny copy of the viewer's pixels (to see that a filter / effect really changes the picture). */
const viewerPixels = () =>
  page.locator('.stage canvas').first().evaluate((c: HTMLCanvasElement) => {
    const t = document.createElement('canvas');
    t.width = 64;
    t.height = 36;
    const g = t.getContext('2d')!;
    g.drawImage(c, 0, 0, 64, 36);
    return [...g.getImageData(0, 0, 64, 36).data];
  });
const pixelDiff = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;
const look = (id: string) => page.locator(`.panel.right .look[data-look="${id}"]`);

test('filters and effects: galleries with previews, they change the picture, and can be removed', async () => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await clips().first().click({ position: { x: 30, y: 30 } });
  await tab('Filtros').click();
  // every tile shows this clip through its filter
  await expect(page.locator('.panel.right .look-img img').first()).toHaveAttribute('src', /^data:image\/jpeg/, { timeout: 10_000 });
  expect(await page.locator('.panel.right .look').count()).toBeGreaterThan(5);
  await page.locator('.panel.right .chip', { hasText: /^Blanco y negro$/ }).click();
  const before = await viewerPixels();
  await look('noir').click();
  await expect(look('noir')).toHaveClass(/active/);
  await expect(page.locator('.panel.right .group-head b', { hasText: 'Filtro: Noir' })).toBeVisible();
  await look('none').click();
  await expect(page.locator('.panel.right .group-head b', { hasText: /^Filtro:/ })).toHaveCount(0);

  await tab('Efectos').click();
  await page.locator('.panel.right .chip', { hasText: /^Todos$/ }).click();
  expect(await page.locator('.panel.right .look').count()).toBeGreaterThan(20);
  await look('invert').click();
  await expect(page.locator('.panel.right .group-head b', { hasText: 'Efecto: Negativo' })).toBeVisible();
  await page.waitForTimeout(400);
  expect(pixelDiff(await viewerPixels(), before), 'the negative effect changes the viewer').toBeGreaterThan(40);
  // animated effects have a speed setting
  await look('glitch').click();
  await expect(prop('Velocidad')).toBeVisible();
  await expect(prop('Intensidad')).toBeVisible();
  await look('none').click();
  await expect(page.locator('.panel.right .group-head b', { hasText: /^Efecto:/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

/** Moves a slider to a value like a user would (React sees a real input event). */
async function slideTo(row: ReturnType<Page['locator']>, where: 'min' | 'max') {
  await row.locator('input.range').evaluate((el: HTMLInputElement, w) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(el, w === 'max' ? el.max : el.min);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, where);
}
const prop = (label: string) => page.locator('.panel.right .prop', { has: page.locator('.prop-head span', { hasText: new RegExp(`^${label}$`) }) });
const shownNumber = async (label: string) => Number((await prop(label).locator('.num input').inputValue()).replace(',', '.'));

test('every slider reaches its whole range (number box agrees)', async () => {
  await clips().first().click({ position: { x: 30, y: 30 } });
  const expectMax: Record<string, number> = { Escala: 1200, 'Posición X': 200, 'Posición Y': 200, Girar: 180, Volumen: 200, Opacidad: 100 };
  const checked: string[] = [];
  for (const name of ['Vídeo', 'Audio', 'Ajustar']) {
    await tab(name).click();
    const rows = page.locator('.panel.right .prop');
    const n = await rows.count();
    for (let i = 0; i < n; i++) {
      const row = rows.nth(i);
      if (!(await row.locator('input.range').count()) || !(await row.locator('.num input').count()) || !(await row.isVisible())) continue;
      const label = (await row.locator('.prop-head span').first().textContent())!.trim();
      await row.scrollIntoViewIfNeeded();
      await slideTo(row, 'max');
      const atMax = Number((await row.locator('.num input').inputValue()).replace(',', '.'));
      const sliderMax = await row.locator('input.range').evaluate((el: HTMLInputElement) => Number(el.max));
      // log sliders (speed / scale) hold log(value)
      const isLog = await row.locator('input.range').evaluate((el: HTMLInputElement) => Number(el.step) === 0.001);
      expect(atMax, `${label}: number box at the slider's end`).toBeCloseTo(isLog ? Math.exp(sliderMax) : sliderMax, 0);
      if (expectMax[label] !== undefined) expect(atMax, `${label} max`).toBeCloseTo(expectMax[label], 0);
      await slideTo(row, 'min');
      checked.push(label);
    }
  }
  expect(checked).toEqual(expect.arrayContaining(['Escala', 'Posición X', 'Volumen', 'Temperatura']));
  await page.keyboard.press('Meta+z'); // leave the clip as it was (one undo per slider is fine too)
  // past the slider's end by typing: 1500 % is kept and the slider stretches to it (a nudge down → ~1490 %, not 1200 %)
  await clips().first().click({ position: { x: 30, y: 30 } });
  await tab('Vídeo').click();
  const escala = page.locator('.panel.right .prop').filter({ has: page.locator('.prop-head span', { hasText: /^Escala$/ }) }).first();
  const before = await escala.locator('.num input').inputValue();
  await escala.locator('.num input').fill('1500');
  await escala.locator('.num input').press('Enter');
  await expect(escala.locator('.num input')).toHaveValue('1500');
  const top = await escala.locator('input.range').evaluate((el: HTMLInputElement) => Math.exp(Number(el.max)));
  expect(top).toBeCloseTo(1500, -1);
  await escala.locator('input.range').evaluate((el: HTMLInputElement) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(el, String(Number(el.value) - 0.007));
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const nudged = Number(await escala.locator('.num input').inputValue());
  expect(nudged).toBeGreaterThan(1400);
  expect(nudged).toBeLessThan(1500);
  await escala.locator('.num input').fill(before);
  await escala.locator('.num input').press('Enter');
  await expect(escala.locator('.num input')).toHaveValue(before);
});

test('mask: pick a shape, sliders and dragging on the viewer move it', async () => {
  await clips().first().click({ position: { x: 30, y: 30 } });
  await tab('Vídeo').click();
  await page.getByRole('button', { name: 'Máscara', exact: true }).click();
  await page.locator('.shape', { hasText: 'Rectángulo' }).click();
  const overlay = page.locator('.mask-overlay');
  await expect(overlay).toBeVisible();
  await expect(overlay.locator('.mask-shape')).toHaveCount(1);
  // slider covers −100…100 (it used to jump between two positions)
  await slideTo(prop('Posición X'), 'max');
  expect(await shownNumber('Posición X')).toBe(100);
  await slideTo(prop('Posición X'), 'min');
  expect(await shownNumber('Posición X')).toBe(-100);
  const box = prop('Posición X').locator('.num input');
  await box.fill('0');
  await box.press('Enter');
  // drag on the viewer: the mask moves (not the clip)
  const b = (await overlay.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + b.width * 0.2, b.y + b.height / 2, { steps: 6 });
  await page.mouse.up();
  expect(await shownNumber('Posición X')).toBeGreaterThan(10);
  // resize with a corner handle
  const w0 = await shownNumber('Ancho');
  const corner = overlay.locator('.mask-handle').nth(2);
  const cb = (await corner.boundingBox())!;
  await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
  await page.mouse.down();
  await page.mouse.move(cb.x + 40, cb.y + 30, { steps: 5 });
  await page.mouse.up();
  expect(await shownNumber('Ancho')).toBeGreaterThan(w0);
  // leaving the mask panel hides the overlay
  await page.getByRole('button', { name: 'Básico', exact: true }).click();
  await expect(overlay).toHaveCount(0);
});

test('split at the playhead, then undo and redo', async () => {
  await clips().first().click({ position: { x: 30, y: 30 } });
  // move the playhead into the first clip by clicking on the ruler
  const box = (await clips().first().boundingBox())!;
  await page.locator('.tl-ruler').click({ position: { x: box.x - (await page.locator('.tl-ruler').boundingBox())!.x + box.width / 2, y: 10 } });
  await page.getByTitle(/^Cortar en el cursor \(/).click();
  await expect(clips()).toHaveCount(3);
  await page.keyboard.press('Meta+z');
  await expect(clips()).toHaveCount(2);
  await page.keyboard.press('Meta+Shift+z');
  await expect(clips()).toHaveCount(3);
});

test('adds a text', async () => {
  await page.locator('.left-tab', { hasText: 'Texto' }).click();
  await page.locator('[data-text-section="add"]').click();
  await page.locator('.text-panel [data-tile="default-text"]').click();
  await expect(page.locator('.tl-clip.text')).toHaveCount(1);
});

test('hides and shows the main track', async () => {
  const eye = page.locator('.tl-head').first().getByTitle(/Ocultar pista/);
  await eye.click();
  await expect(page.locator('.tl-head').first().getByTitle(/Mostrar pista/)).toBeVisible();
  await page.locator('.tl-head').first().getByTitle(/Mostrar pista/).click();
});

test('exports an MP4 in the background', async () => {
  await page.locator('.topbar .btn.primary').click();
  await expect(page.locator('.modal')).toContainText('Exportar vídeo');
  await page.locator('.modal input.input').first().fill('orion-test');
  await page.locator('.modal .btn.primary').click();
  await expect(page.locator('.export-jobs .ej-row.done')).toHaveCount(1, { timeout: 90_000 });
  // no coffee reminder on a normal export (only once, on the 10th)
  await expect(page.locator('.coffee-nudge')).toHaveCount(0);
  await expect.poll(() => {
    try {
      return statSync(join(downloads, 'orion-test.mp4')).size;
    } catch {
      return 0;
    }
  }, { timeout: 15_000 }).toBeGreaterThan(10_000);
});

test('the project is saved and listed in Proyectos', async () => {
  await expect(page.getByText('Guardado', { exact: false })).toBeVisible({ timeout: 15_000 });
  await page.locator('.project-bar .btn').first().click();
  await expect(page.locator('.modal')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('.modal-back').first().click({ position: { x: 5, y: 5 } }).catch(() => {});
});

test('about, suggestions and licenses dialogs open (nothing is sent)', async () => {
  await page.locator('.coffee-btn').click();
  await expect(page.locator('.modal')).toContainText('Rafa');
  await page.getByText('Enviar una sugerencia').click();
  await expect(page.locator('.modal')).toContainText('Enviar una sugerencia');
  await expect(page.locator('.modal .btn.primary')).toBeDisabled(); // empty message
  await page.locator('.modal .icon-btn').first().click();
  await page.locator('.coffee-btn').click();
  await page.getByText('Licencias y créditos').click();
  await expect(page.locator('.modal')).toContainText('Licencias');
  await expect(page.locator('.modal')).toContainText('mediabunny');
  await page.locator('.modal .modal-head .icon-btn').first().click();
  await expect(page.locator('.modal')).toHaveCount(0);
  // coffee: the thank-you dance and, at the same time, how to pay (nothing opens by itself)
  await page.locator('.coffee-btn').click();
  await page.locator('.treat').first().click();
  await expect(page.locator('.thanks-video')).toBeVisible();
  await expect(page.locator('.pay-btn')).toHaveCount(2);
  await expect(page.locator('.pay-btn.paypal')).toBeVisible();
  // card (Stripe): the 1 € coffee opens its own Stripe link (recorded instead of opening a window)
  await page.evaluate(() => {
    const w = window as unknown as { __opened: string[]; __open: typeof window.open };
    w.__opened = [];
    w.__open = window.open;
    window.open = ((u?: string | URL) => (w.__opened.push(String(u)), null)) as typeof window.open;
  });
  await page.locator('.pay-btn.card').click();
  const opened = await page.evaluate(() => {
    const w = window as unknown as { __opened: string[]; __open: typeof window.open };
    window.open = w.__open;
    return w.__opened;
  });
  expect(opened).toEqual(['https://buy.stripe.com/8x25kFddS9QK0HBfhab7y00?client_reference_id=leo']);
  await page.locator('.about-close').click(); // the X stays clickable over the thank-you screen
  await expect(page.locator('.modal')).toHaveCount(0);
});

test('coffee reminder: once on the 10th export, and "Ya he invitado" hides it for good', async () => {
  // pretend 8 exports were already made (one was made above): the next one is the 10th
  expect(await page.evaluate(() => localStorage.getItem('orion.exportCount'))).toBe('1');
  await page.evaluate(() => localStorage.setItem('orion.exportCount', '9'));
  await page.locator('.topbar .btn.primary').click();
  await page.locator('.modal input.input').first().fill('orion-test-10');
  await page.locator('.modal .btn.primary').click();
  await expect(page.locator('.export-jobs .ej-row.done')).toHaveCount(2, { timeout: 90_000 });
  await expect(page.locator('.coffee-nudge')).toHaveCount(1);
  await page.locator('.coffee-nudge .coffee-done').click();
  await expect(page.locator('.coffee-nudge')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('orion.donated'))).toBe('1');
  // the coffee dialog thanks instead of offering the button again
  await page.locator('.coffee-btn').click();
  await expect(page.locator('.about-donated')).toBeVisible();
  await expect(page.locator('.modal .coffee-done')).toHaveCount(0);
  await page.locator('.about-close').click();
});

test('voice isolation shows real progress and finishes', async () => {
  await page.locator('.left-tab[data-left-tab="media"]').click();
  await page.locator('.panel-body input[type=file]').first().setInputFiles([testClip('noisy.wav')]);
  await expect(page.locator('[data-media-id]')).toHaveCount(3, { timeout: 30_000 });
  await page.locator('[data-media-id]').nth(2).dblclick();
  const audioClip = page.locator('.tl-clip', { hasText: 'noisy.wav' });
  await expect(audioClip).toHaveCount(1);
  await audioClip.click({ position: { x: 20, y: 12 } });
  await tab('Audio').click();
  // remember every percentage the bar shows
  await page.evaluate(() => {
    const seen: number[] = ((window as unknown as { __pct: number[] }).__pct = []);
    new MutationObserver(() => {
      const el = document.querySelector('.fx-progress-box');
      const v = el?.getAttribute('aria-valuenow');
      if (v != null && seen[seen.length - 1] !== Number(v)) seen.push(Number(v));
    }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  await page.locator('.panel.right').getByRole('button', { name: 'Aislar voz', exact: true }).click();
  await expect(page.locator('.panel.right .fx-done')).toBeVisible({ timeout: 60_000 });
  const seen = await page.evaluate(() => (window as unknown as { __pct: number[] }).__pct);
  // it went up and never back
  expect(seen.every((v, i) => i === 0 || v >= seen[i - 1])).toBe(true);
  await expect(audioClip.locator('.fx')).toContainText('Voz aislada');
  await expect(audioClip.locator('.clip-fx-progress')).toHaveCount(0);
  await page.locator('.panel.right [data-voice="none"]').click();
});

test('switching language translates the editor and back', async () => {
  const exportBtn = page.locator('.topbar .btn.primary');
  await page.locator('.lang-btn').click();
  await page.locator('.lang-opt', { hasText: 'English' }).click();
  await expect(exportBtn).toHaveText(/Export$/);
  await expect(page.locator('.coffee-btn')).toContainText('coffee');
  await expect(page.locator('.lang-btn')).toContainText('EN');
  // the Mac menus follow
  await expect.poll(() => app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.map((i) => i.label) ?? [])).toContain('Edit');
  // user content is never translated
  await expect(page.locator('.tl-clip:not(.text)').first()).toContainText('clip1.mp4');

  await page.locator('.lang-btn').click();
  await page.locator('.lang-opt', { hasText: 'Français' }).click();
  await expect(exportBtn).toHaveText(/Exporter/);

  await page.locator('.lang-btn').click();
  await page.locator('.lang-opt', { hasText: 'Português' }).click();
  await expect(exportBtn).toHaveText(/Exportar/);
  await expect(page.locator('.coffee-btn')).not.toContainText('Invítame');

  await page.locator('.lang-btn').click();
  await page.locator('.lang-opt', { hasText: 'Español' }).click();
  await expect(page.locator('.coffee-btn')).toContainText('Invítame a un café');
});

test('the language is remembered after restarting', async () => {
  await page.locator('.lang-btn').click();
  await page.locator('.lang-opt', { hasText: 'English' }).click();
  await page.reload();
  await page.waitForSelector('.topbar');
  await expect(page.locator('.lang-screen')).toHaveCount(0);
  // Leo opens on the start screen; the project is there to continue
  await page.getByTestId('home-continue').click();
  await expect(page.getByTestId('home')).toHaveCount(0);
  await expect(page.locator('.topbar .btn.primary')).toHaveText(/Export$/, { timeout: 10_000 });
});

test('phone: home → new project → timeline, clip tools, split, sheets', async () => {
  // a phone-sized window switches to the mobile editor
  await page.setViewportSize({ width: 412, height: 900 });
  await expect(page.locator('.m-home')).toBeVisible();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.m-new[data-start="video"]').click()]);
  await chooser.setFiles([CLIP1, CLIP2]);
  // straight to the timeline with both clips, nothing selected
  await expect(page.locator('.mt-clip')).toHaveCount(2, { timeout: 30_000 });
  await expect(page.locator('.m-tool[data-tool="overlay"]')).toBeVisible();
  // swipe the timeline (scroll) = move the playhead
  await page.locator('.mt').evaluate((el) => {
    el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true }));
    el.scrollLeft = 140;
  });
  await expect.poll(() => page.evaluate(() => (document.querySelector('.mt-time b')?.textContent ?? ''))).not.toBe('00:00');
  // trimming: the edge sticks to the playhead when it gets close (magnet)
  await page.locator('.mt-clip').first().click({ position: { x: 30, y: 30 } });
  const dur = async () => Number((await page.locator('.mt-clip').first().locator('.mt-dur').textContent())!.replace('s', ''));
  const before = await dur();
  // px per second of the timeline (the starting zoom shows ~10 s, so it depends on the window width)
  const pps = (await page.locator('.mt-clip').first().boundingBox())!.width / before;
  const head = (await page.locator('.mt-playhead').boundingBox())!;
  const handle = (await page.locator('.mt-clip').first().locator('.mt-handle.l').boundingBox())!;
  await page.mouse.move(handle.x + handle.width - 2, handle.y + handle.height / 2); // the grip is outside the clip: its inner edge is the clip edge
  await page.mouse.down();
  await page.mouse.move(head.x - 6, handle.y + handle.height / 2, { steps: 8 }); // stop a few px short
  await page.mouse.up();
  const t = await page.locator('.mt').evaluate((el, k) => el.scrollLeft / k, pps);
  await expect.poll(dur).toBeCloseTo(before - Math.round(t * 10) / 10, 1);
  // tap a clip → its tools; split at the playhead
  await page.locator('.mt-clip').first().click({ position: { x: 30, y: 30 } });
  await expect(page.locator('.m-tool[data-tool="split"]')).toBeVisible();
  await page.locator('.m-tool[data-tool="split"]').click();
  await expect(page.locator('.mt-clip')).toHaveCount(3);
  // a tool opens its panel as a sheet
  await page.locator('.m-tool[data-tool="speed"]').click();
  await expect(page.locator('.m-sheet')).toBeVisible();
  await page.locator('.m-sheet-head .icon-btn').click();
  await expect(page.locator('.m-sheet')).toHaveCount(0);
  // filters and effects open as galleries
  await page.locator('.m-tool[data-tool="filters"]').click();
  await expect(page.locator('.m-sheet .look-grid')).toBeVisible();
  await page.locator('.m-sheet-head .icon-btn').click();
  await page.locator('.m-tool[data-tool="effects"]').click();
  await expect(page.locator('.m-sheet .look-grid')).toBeVisible();
  await page.locator('.m-sheet .look[data-look="pixel"]').click();
  await expect(page.locator('.m-sheet .look[data-look="pixel"]')).toHaveClass(/active/);
  await page.locator('.m-sheet .look[data-look="none"]').click();
  await expect(page.locator('.m-sheet .look[data-look="none"]')).toHaveClass(/active/);
  await page.locator('.m-sheet-head .icon-btn').click();
  await expect(page.locator('.m-sheet')).toHaveCount(0);
  // hold a main-track clip: squares appear, drag it to the front, it becomes the first clip
  const mainOrder = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.mt-clip')]
        .filter((el) => el.offsetHeight === 56)
        .sort((x, y) => x.offsetLeft - y.offsetLeft)
        .map((el) => el.dataset.clip!),
    );
  const order0 = await mainOrder();
  const held = page.locator(`.mt-clip[data-clip="${order0[1]}"]`);
  const hb = (await held.boundingBox())!;
  const hx = Math.max(hb.x + 24, Math.min(hb.x + hb.width - 24, 200)); // not on the transition joints at the edges
  await page.mouse.move(hx, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(650);
  await expect(page.locator('.mt-reorder .mt-tile')).toHaveCount(3);
  await page.mouse.move(4, hb.y + hb.height / 2, { steps: 10 });
  await expect(page.locator('.mt-tile.dragging')).toHaveAttribute('data-index', '0');
  await page.mouse.up();
  await expect(page.locator('.mt-reorder')).toHaveCount(0);
  await expect.poll(mainOrder).toEqual([order0[1], order0[0], order0[2]]);
  // the held clip is selected; one undo puts the order back
  await page.locator('[title="Deshacer"], [title="Undo"]').first().click();
  await expect.poll(mainOrder).toEqual(order0);
  // copy, paste, cut
  await page.locator(`.mt-clip[data-clip="${order0[0]}"]`).click({ position: { x: 30, y: 30 } });
  await page.locator('.m-tool[data-tool="copy"]').click();
  await page.locator('.m-tool[data-tool="paste"]').click();
  await expect(page.locator('.mt-clip')).toHaveCount(4);
  await page.locator('.m-tool[data-tool="cut"]').click();
  await expect(page.locator('.mt-clip')).toHaveCount(3);
  // cutting leaves nothing selected: the general bar, with Paste (still in the clipboard)
  await expect(page.locator('.m-tool[data-tool="paste"]')).toBeVisible();
  await expect(page.locator('.m-tool[data-tool="text"]')).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
});

test('photo: erase an object with AI (beta), then save the picture', async () => {
  const PHOTO = testClip('photo.jpg');
  await page.locator('.panel-body input[type=file]').first().setInputFiles([PHOTO]);
  const item = page.locator('[data-media-id][title^="photo.jpg"]');
  await item.waitFor({ timeout: 30_000 });
  await item.dblclick();
  const clip = page.locator('.tl-clip', { hasText: 'photo.jpg' }).first();
  await clip.click({ position: { x: 12, y: 20 } });
  await page.locator('.panel.right [data-tool="erase"]').click();
  const dialog = page.getByTestId('erase-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.locator('.erase-loading, .qk-cover')).toHaveCount(0, { timeout: 20_000 });
  // photos open on «Borrar» (LaMa) and the modes without AI; «Borrar» → the brush, paint over the red block (x 300–360, y 180–300 of the 640×400 photo)
  await page.locator('.erase-picks [data-quality="high"]').click();
  const b = (await page.getByTestId('erase-mask').boundingBox())!;
  const at = (x: number, y: number) => [b.x + (x * b.width) / 640, b.y + (y * b.height) / 400] as const;
  for (let y = 172; y <= 308; y += 12) {
    await page.mouse.move(...at(290, y));
    await page.mouse.down();
    await page.mouse.move(...at(372, y), { steps: 6 });
    await page.mouse.up();
  }
  // «Eliminar»: the model runs on this computer; then back (kept) and close (saved)
  await page.getByTestId('erase-go').click();
  await expect(page.getByTestId('erase-go')).toBeDisabled();
  await expect(page.getByTestId('erase-hand-ok')).toBeEnabled({ timeout: 90_000 });
  await page.getByTestId('erase-hand-ok').click();
  await page.getByTestId('erase-apply').click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  const erased = page.locator('[data-media-id][title^="photo (sin objetos).jpg"]');
  await expect(erased).toHaveCount(1);
  await expect(page.locator('.tl-clip', { hasText: 'photo (sin objetos).jpg' })).toHaveCount(1);
  const redShare = (sel: string) =>
    page.locator(sel).locator('img').first().evaluate(async (img: HTMLImageElement) => {
      await img.decode().catch(() => {});
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 40;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0, 64, 40);
      const d = g.getImageData(0, 0, 64, 40).data;
      let red = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 150 && d[i + 1] < 110 && d[i + 2] < 110) red++;
      return red / (64 * 40);
    });
  expect(await redShare('[data-media-id][title^="photo.jpg"]')).toBeGreaterThan(0.01);
  expect(await redShare('[data-media-id][title^="photo (sin objetos).jpg"]')).toBeLessThan(0.002);
  // undo brings the original picture back
  await page.keyboard.press('Meta+z');
  await expect(page.locator('.tl-clip', { hasText: 'photo.jpg' })).toHaveCount(1);

  // "Foto" export: one picture of the viewer, saved as JPG
  await page.locator('.topbar .btn.primary').click();
  await page.locator('.modal .chip[data-mode="photo"]').click();
  await page.locator('.modal input.input').first().fill('foto-test');
  await page.getByTestId('save-photo').click();
  await expect.poll(() => {
    try {
      return statSync(join(downloads, 'foto-test.jpg')).size;
    } catch {
      return 0;
    }
  }, { timeout: 30_000 }).toBeGreaterThan(5_000);
});

test('erasing in a video runs in the background («En marcha» pill) and can be cancelled', async () => {
  const video = page.locator('.tl-clip', { hasText: 'clip1.mp4' }).first();
  await video.click({ position: { x: 12, y: 20 } });
  await page.locator('.panel.right [data-tool="erase"]').click();
  await expect(page.locator('.erase-loading, .qk-cover')).toHaveCount(0, { timeout: 20_000 });
  // videos open straight on the brush; «Eliminar» (erase-apply on videos) runs the job outside the dialog
  const b = (await page.getByTestId('erase-mask').boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.4, b.y + b.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.55, { steps: 4 });
  await page.mouse.up();
  await page.getByTestId('erase-apply').click();
  await expect(page.getByTestId('erase-dialog')).toHaveCount(0);
  // Dec 2026: video erase no longer blocks the editor — it runs behind the top bar's «En marcha» pill (real %, Cancelar)
  await expect(page.locator('.busy-cover')).toHaveCount(0);
  const pill = page.getByTestId('jobs-pill');
  await expect(pill).toHaveCount(1, { timeout: 10_000 });
  await pill.click();
  await page.locator('.jobs-menu [data-busy^="erase:"] button').first().click(); // its ✕ (title is translated)
  await expect(pill).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator('.tl-clip', { hasText: '(sin objetos)' })).toHaveCount(0);
});


test('settings: open from the gear, options apply at once and are remembered', async () => {
  // nothing covers the gear (the project bar once did)
  const gear = await page.locator('.topbar .settings-btn').boundingBox();
  expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.settings-btn'), [gear!.x + gear!.width / 2, gear!.y + gear!.height / 2])).toBe(true);
  await page.locator('.topbar .settings-btn').click();
  await expect(page.locator('.modal.settings')).toBeVisible();
  // time display without frames
  const time = page.locator('.preview b').first();
  await page.locator('[data-pref="timecode"] button').nth(1).click();
  await expect(time).toHaveText(/^\d\d:\d\d$/);
  await page.locator('[data-pref="timecode"] button').nth(0).click();
  await expect(time).toHaveText(/^\d\d:\d\d:\d\d$/);
  // the magnet switch and the timeline's magnet button are the same setting
  await page.locator('[data-pref="magnet"]').click();
  await expect(page.locator('[data-pref="magnet"]')).toHaveAttribute('aria-checked', 'false');
  await page.locator('[data-pref="magnet"]').click();
  // photo duration: typed, saved on this device
  const photo = page.locator('[data-pref="imageSeconds"]');
  await photo.fill('3');
  await photo.press('Enter');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('orion.prefs') ?? '{}').imageSeconds)).toBe(3);
  // every tab opens; storage shows real sizes
  for (const t of ['performance', 'storage', 'general']) {
    await page.locator(`.set-tabs [data-tab="${t}"]`).click();
    await expect(page.locator('.set-row').first()).toBeVisible();
  }
  // computers: preview quality choices are here too, and Automática says it uses the full quality
  await page.locator('.set-tabs [data-tab="performance"]').click();
  await expect(page.locator('[data-pref="previewQuality"] button')).toHaveCount(4);
  await expect(page.getByTestId('tier-note')).toBeVisible();
  await page.locator('.set-tabs [data-tab="storage"]').click();
  await expect(page.locator('[data-size="total"]')).not.toHaveText('…');
  // themes: picking one recolours the whole app at once (and the gear stays reachable, not under "Proyectos")
  await page.locator('.set-tabs [data-tab="general"]').click();
  await expect(page.locator('[data-theme-id]')).toHaveCount(10);
  await page.locator('[data-theme-id="flowers"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'flowers');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundImage)).toContain('svg');
  await page.locator('[data-theme-id="light"]').click();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim())).toBe('#e9e9ee');
  // back to how it came
  await page.getByTestId('reset-prefs').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => localStorage.getItem('orion.prefs'))).toBeNull();
  await page.keyboard.press('Escape');
  await expect(page.locator('.modal.settings')).toHaveCount(0);
});

test('transitions: drag one from the panel onto a cut; click it to change, apply to all, remove', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // computers: no buttons on the cuts, transitions come from their own panel
  await expect(page.locator('.tl-track.main .joint')).toHaveCount(0);
  await page.locator('.left-tab[data-left-tab="transitions"]').click();
  // groups like mobile editors, hundreds of them (the big set is loaded on demand)
  await page.locator('[data-transition-section="trending"]').click();
  await expect.poll(() => page.locator('.tr-item canvas').count()).toBeGreaterThanOrEqual(30);
  await page.locator('[data-transition-section="3d"]').click();
  await expect.poll(() => page.locator('.tr-item canvas').count()).toBeGreaterThanOrEqual(40);
  await page.getByTestId('transition-search').fill('zoom');
  await expect.poll(() => page.locator('.tr-item').count()).toBeGreaterThanOrEqual(5);
  await page.getByTestId('transition-search').fill('');
  await page.locator('[data-transition-section="trending"]').click();
  const track = page.locator('.tl-track.main');
  const second = await track.locator('.tl-clip').nth(1).boundingBox();
  const tb = await track.boundingBox();
  await page.locator('.tr-item[data-transition-tile="circle"]').dragTo(track, { targetPosition: { x: second!.x - tb!.x + 2, y: tb!.height / 2 } });
  const mark = track.locator('.tl-trans:not(.drop)');
  await expect(mark).toHaveCount(1);
  // click it: its settings (length, apply to all, remove)
  await mark.first().click();
  await expect(page.locator('.tp')).toBeVisible();
  await expect(page.locator('.tp .tr-item[data-transition="circle"]')).toHaveClass(/active/);
  // one of the big WebGL set, found by searching
  await page.locator('.tp').getByTestId('transition-search').fill('cube');
  await page.locator('.tp [data-transition="gl:Cube"] .tr-pick').click();
  await expect(page.locator('.tp [data-transition="gl:Cube"]')).toHaveClass(/active/);
  await page.locator('.tp').getByTestId('transition-search').fill('');
  await page.getByTestId('transition-all').click();
  const all = await mark.count();
  expect(all).toBeGreaterThanOrEqual(1);
  await page.locator('.tp .tr-item[data-transition="none"] button').click();
  await expect(mark).toHaveCount(all - 1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.tp')).toHaveCount(0);
  // leave the project as it was
  for (let i = 0; i < 3; i++) await page.keyboard.press('Meta+z');
  await page.locator('.left-tab[data-left-tab="media"]').click();
});

test('the playhead sticks to clip edges while dragging it (magnet)', async () => {
  const second = await page.locator('.tl-track.main .tl-clip').nth(1).boundingBox();
  const ruler = await page.locator('.tl-ruler').boundingBox();
  const y = ruler!.y + ruler!.height / 2;
  await page.mouse.move(second!.x + 30, y);
  await page.mouse.down();
  await page.mouse.move(second!.x + 4, y, { steps: 4 });
  await expect(page.locator('.snap-line')).toHaveCount(1);
  await page.mouse.move(second!.x + 60, y, { steps: 4 });
  await expect(page.locator('.snap-line')).toHaveCount(0);
  await page.mouse.up();
});

test('timeline zoom keeps the pointer (pinch) or the playhead (keys, slider) in place', async () => {
  const clip = page.locator('.tl-track.main .tl-clip').nth(1);
  const at = (await clip.boundingBox())!;
  const ruler = (await page.locator('.tl-ruler').boundingBox())!;
  // pinch / ⌘+wheel over the second clip's start: that moment stays under the pointer
  await page.mouse.move(at.x + 3, at.y + at.height / 2);
  await page.keyboard.down('Meta');
  await page.mouse.wheel(0, -60);
  await page.keyboard.up('Meta');
  await expect.poll(async () => (await clip.boundingBox())!.width).toBeGreaterThan(at.width * 1.3);
  // the pointer is still over the same moment of the clip (3 px in before → 3 px × the zoom now)
  const b = (await clip.boundingBox())!;
  expect(Math.abs(at.x + 3 - b.x - (3 * b.width) / at.width)).toBeLessThan(2);
  // + / − keys: the playhead stays where it is
  await page.mouse.click(at.x + 40, ruler.y + ruler.height / 2);
  const ph = (await page.locator('.playhead').boundingBox())!.x;
  const w0 = (await clip.boundingBox())!.width;
  await page.keyboard.press('=');
  await expect.poll(async () => (await clip.boundingBox())!.width).toBeGreaterThan(w0 * 1.1);
  expect(Math.abs((await page.locator('.playhead').boundingBox())!.x - ph)).toBeLessThan(3);
  await page.keyboard.press('-');
  await page.keyboard.press('-');
  expect(Math.abs((await page.locator('.playhead').boundingBox())!.x - ph)).toBeLessThan(3);
  await page.locator(".tl-toolbar .spacer + button").click();
});

test("the selected clip's grips win over the next clip and a transition on the cut", async () => {
  const first = page.locator('.tl-track.main .tl-clip').first();
  await first.click();
  await expect(first).toHaveClass(/selected/);
  const b = (await first.boundingBox())!;
  // the right grip sticks out 10 px over the next clip: the next clip's left grip must not take the click
  const hit = await page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    return el?.classList.contains('handle') && el.classList.contains('r') && el.parentElement?.classList.contains('selected');
  }, [b.x + b.width + 5, b.y + b.height / 2]);
  expect(hit).toBe(true);
  await page.keyboard.press('Escape');
});

test('keyframes: right click a diamond → how the movement arrives at it (ease in / out…) or delete it', async () => {
  const clip = page.locator('.tl-track.main .tl-clip').first();
  const b = (await clip.boundingBox())!;
  const ruler = (await page.locator('.tl-ruler').boundingBox())!;
  const y = ruler.y + ruler.height / 2;
  await clip.click({ position: { x: b.width / 2, y: b.height - 6 } });
  await expect(clip).toHaveClass(/selected/);
  await page.mouse.click(b.x + b.width * 0.2, y);
  await page.locator('.kbtns .kb').first().click();
  await page.mouse.click(b.x + b.width * 0.7, y);
  await page.locator('.kbtns .kb').first().click();
  const marks = clip.locator('.kf');
  await expect(marks).toHaveCount(2);
  // the second diamond: how the movement from the first one arrives at it (CapCut)
  await marks.last().click({ button: 'right' });
  await expect(page.locator('.ctx-menu .ctx-header')).toBeVisible();
  await page.locator('.ctx-menu .ctx-item').nth(1).click(); // Desaceleración
  await expect(clip.locator('.kf.eased')).toHaveCount(1);
  await marks.last().click({ button: 'right' });
  await expect(page.locator('.ctx-menu .ctx-item').nth(1).locator('svg')).toHaveCount(1); // ✓ on the chosen one
  await page.keyboard.press('Escape');
  // nothing arrives at the first diamond: its curves are off
  await marks.first().click({ button: 'right' });
  await expect(page.locator('.ctx-menu .ctx-item').first()).toBeDisabled();
  await page.keyboard.press('Escape');
  // click a diamond = it's picked: ⌫ deletes that keyframe, not the clip
  const clipsBefore = await page.locator('.tl-clip').count();
  await marks.first().click();
  await expect(clip.locator('.kf.picked')).toHaveCount(1);
  await page.keyboard.press('Backspace');
  await expect(marks).toHaveCount(1);
  expect(await page.locator('.tl-clip').count()).toBe(clipsBefore);
  for (let i = 0; i < 4; i++) await page.keyboard.press('Meta+z');
  await expect(marks).toHaveCount(0);
});

test('phone: keyframes show on the clip; tap one = its curve menu, drag = move it', async () => {
  await page.setViewportSize({ width: 412, height: 900 });
  // the phone editor starts at its home screen: open the project we were editing (the newest)
  await expect(page.locator('.m-home, .mt-playhead').first()).toBeVisible();
  if (await page.locator('.m-home').isVisible()) (await page.locator('.m-home-row:has(.m-row-thumbs > *)').first().click(), await page.locator('.m-pcell').first().click());
  // finished exports listed at the bottom would cover the timeline: clear them (their × buttons)
  const jobs = page.locator('.export-jobs .ej-row .icon-btn.sm');
  while (await jobs.count()) await jobs.last().click();
  const head = (await page.locator('.mt-playhead').boundingBox())!;
  const clip = page.locator('.mt-row.main .mt-clip').first();
  await expect(clip).toBeVisible();
  // slide the timeline so the playhead (the middle of the screen) is a bit inside the first clip
  const c0 = (await clip.boundingBox())!;
  await page.locator('.mt').evaluate((el, dx) => {
    el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true }));
    el.scrollLeft += dx;
    window.dispatchEvent(new TouchEvent('touchend', { bubbles: true }));
  }, c0.x + 30 - head.x);
  await page.waitForTimeout(400);
  const cb = (await clip.boundingBox())!;
  await clip.click({ position: { x: head.x - cb.x - 10, y: cb.height - 8 } });
  await expect(clip).toHaveClass(/sel/);
  const diamondBtn = page.locator('button.icon-btn:has(svg.lucide-diamond)');
  await diamondBtn.click();
  await page.locator('.mt').evaluate((el) => {
    el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true }));
    el.scrollLeft += 50;
    window.dispatchEvent(new TouchEvent('touchend', { bubbles: true }));
  });
  await page.waitForTimeout(400);
  await diamondBtn.click();
  const marks = clip.locator('.mt-kf');
  await expect(marks).toHaveCount(2);
  // tap the second diamond: the playhead goes there and its menu opens with the curves (how it arrives there)
  const k0 = (await marks.last().boundingBox())!;
  await page.mouse.click(k0.x + k0.width / 2, k0.y + k0.height / 2);
  await expect(page.locator('.ctx-menu .ctx-header')).toBeVisible();
  await page.locator('.ctx-menu .ctx-item').first().click(); // Aceleración
  await expect(clip.locator('.mt-kf.eased')).toHaveCount(1);
  // drag the second one: it moves (and keeps being a keyframe)
  const k1 = marks.last();
  const t1 = Number(await k1.getAttribute('data-key-time'));
  const kb = (await k1.boundingBox())!;
  await page.mouse.move(kb.x + kb.width / 2, kb.y + kb.height / 2);
  await page.mouse.down();
  await page.mouse.move(kb.x + kb.width / 2 + 30, kb.y + kb.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Number(await marks.last().getAttribute('data-key-time'))).toBeGreaterThan(t1 + 0.1);
  await expect(page.locator('.ctx-menu')).toHaveCount(0); // a drag is not a tap
  for (let i = 0; i < 4; i++) await page.locator('[title="Deshacer"], [title="Undo"]').first().click();
  await expect(marks).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
});

test('sharpness when enlarging (FSR): a zoomed-in clip comes out crisper, same picture, and it can be turned off', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const clip = page.locator('.tl-track.main .tl-clip').first();
  const b = (await clip.boundingBox())!;
  const ruler = (await page.locator('.tl-ruler').boundingBox())!;
  await clip.click({ position: { x: b.width / 2, y: b.height - 6 } });
  await page.mouse.click(b.x + b.width / 2, ruler.y + ruler.height / 2);
  const escala = page.locator('.panel.right .prop').filter({ has: page.locator('.prop-head span', { hasText: /^(Escala|Scale)$/ }) }).first();
  const before = await escala.locator('.num input').inputValue();
  await escala.locator('.num input').fill('400');
  await escala.locator('.num input').press('Enter');
  await page.waitForTimeout(500);
  // the preview's pixels (kept in the page), and how much detail (edges) they have
  const snap = () =>
    page.evaluate(() => {
      const c = document.querySelector('.canvas-wrap canvas') as HTMLCanvasElement;
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      const w = window as unknown as { __snaps?: Uint8ClampedArray[] };
      (w.__snaps ??= []).push(d);
      let g = 0;
      for (let y = 0; y < c.height - 1; y += 2)
        for (let x = 0; x < c.width - 1; x += 2) {
          const i = (y * c.width + x) * 4;
          g += Math.abs(d[i + 1] - d[i + 5]) + Math.abs(d[i + 1] - d[i + c.width * 4 + 1]);
        }
      return g;
    });
  const setSharp = async (on: boolean) => {
    await page.locator('.topbar .settings-btn').click();
    await page.locator('.set-tabs [data-tab="performance"]').click();
    const sw = page.locator('[data-pref="sharpZoom"]');
    if ((await sw.getAttribute('aria-checked')) !== String(on)) await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', String(on));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
  };
  await setSharp(true);
  const sharp = await snap();
  await setSharp(false);
  const plain = await snap();
  await setSharp(true);
  const diff = await page.evaluate(() => {
    const [a, b] = (window as unknown as { __snaps: Uint8ClampedArray[] }).__snaps.slice(-2);
    let sum = 0;
    let changed = 0;
    for (let i = 0; i < a.length; i += 4) {
      const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      sum += d;
      if (d > 6) changed++;
    }
    return { mean: sum / (a.length / 4) / 3, changed: changed / (a.length / 4) };
  });
  expect(diff.changed).toBeGreaterThan(0.002); // FSR really drew it
  expect(diff.mean).toBeLessThan(6); // …and it's the same picture (not flipped, not shifted)
  expect(sharp).toBeGreaterThan(plain); // with crisper edges
  // Escape (closing Configuración) also unselected the clip: select it again to put its scale back
  await clip.click({ position: { x: b.width / 2, y: b.height - 6 } });
  await escala.locator('.num input').fill(before);
  await escala.locator('.num input').press('Enter');
});

test('speed keeps the voice pitch (unless "Cambiar tono del audio"); export with a sped-up clip; the progress bar shows', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const clip = page.locator('.tl-track.main .tl-clip').first();
  const b = (await clip.boundingBox())!;
  await clip.click({ position: { x: b.width / 2, y: b.height - 6 } });
  await page.locator('.main-tabs [data-main-tab="speed"]').click();
  const pitch = page.locator('[data-toggle="changePitch"]');
  await expect(pitch).toBeVisible();
  await expect(pitch).not.toHaveClass(/\bon\b/); // off by default = same pitch
  await pitch.click();
  await expect(pitch).toHaveClass(/\bon\b/);
  await pitch.click();
  await expect(pitch).not.toHaveClass(/\bon\b/);
  await page.locator('.chips .chip', { hasText: /^1\.5x$/ }).click();
  // progress bars are really drawn (with the default theme their colour was invalid: transparent)
  const fill = await page.evaluate(() => {
    const p = document.createElement('div');
    p.className = 'progress';
    const d = document.createElement('div');
    p.appendChild(d);
    document.body.appendChild(p);
    const bg = getComputedStyle(d).backgroundImage;
    p.remove();
    return bg;
  });
  expect(fill).toMatch(/gradient\(.*rgb/);
  // export it: the stretched sound is mixed in
  const done = await page.locator('.export-jobs .ej-row.done').count();
  await page.locator('.topbar .btn.primary').click();
  await page.locator('.modal input.input').first().fill('orion-speed');
  await page.locator('.modal .btn.primary').click();
  await expect(page.locator('.export-jobs .ej-row.done')).toHaveCount(done + 1, { timeout: 90_000 });
  await expect.poll(() => {
    try {
      return statSync(join(downloads, 'orion-speed.mp4')).size;
    } catch {
      return 0;
    }
  }, { timeout: 15_000 }).toBeGreaterThan(10_000);
  await page.keyboard.press('Meta+z');
});

test('texts like CapCut: left panel (add / effects / templates / yours), right panel (Básico with keyframes, Burbuja, Efectos, Animación), fonts that ship with the app', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press('Escape');
  const before = await page.locator('.tl-clip.text').count();
  await page.locator('.left-tab', { hasText: /^(Texto|Text)$/ }).click(); // the app may be in English here
  // left: "Agregar texto" → a sample text, selected in the box: typing replaces it
  await page.locator('[data-text-section="add"]').click();
  await page.locator('.text-panel [data-tile="default-text"]').click();
  await expect(page.locator('.tl-clip.text')).toHaveCount(before + 1);
  const editor = page.locator('.panel.right .text-editor');
  await expect(editor.locator('[data-testid="text-input"]')).toBeFocused();
  await page.keyboard.type('Me gustan los caballos');
  await expect(editor.locator('[data-testid="text-input"]')).toHaveValue('Me gustan los caballos');
  // left: templates and effects in categories (each click adds a new text)
  await page.locator('[data-text-section="templates"]').click();
  expect(await page.locator('.text-panel .te-tile').count()).toBeGreaterThan(8);
  await page.locator('[data-text-section="effects"]').click();
  expect(await page.locator('.text-panel .te-tile').count()).toBeGreaterThan(8);
  // right: Texto · Básico — font (they come with the app: no internet), bold / italic, case
  await editor.locator('[data-text-main="text"]').click();
  await editor.locator('[data-text-sub="basic"]').click();
  await editor.locator('[data-testid="font-select"]').click();
  await editor.locator('[data-font-cat="A mano"]').click();
  await editor.locator('[data-font="Pacifico"]').click();
  await expect(editor.locator('[data-testid="font-select"]')).toHaveText(/Pacifico/);
  await expect.poll(() => page.evaluate(() => document.fonts.check('400 30px "Pacifico"', 'Hola'))).toBe(true);
  const italic = editor.locator('[data-format="italic"]');
  await italic.click();
  await expect(italic).toHaveClass(/active/);
  await editor.locator('[data-case="upper"]').click();
  await expect(editor.locator('[data-case="upper"]')).toHaveClass(/active/);
  // colour with keyframes: ◆ here, another colour later → two diamonds on the text clip
  const clip = page.locator('.tl-clip.text.selected');
  const colorKeys = editor.locator('.te-colorprop').first().locator('.kb');
  await colorKeys.click();
  await page.keyboard.press('ArrowRight');
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowRight');
  await editor.locator('[data-colors="text"] .te-swatch[title="#facc15"]').click();
  await expect(clip.locator('.kf')).toHaveCount(2);
  // a switchable group (Curva) changes the picture
  const viewer = page.locator('.preview canvas').first();
  const shot0 = await viewer.screenshot();
  await editor.locator('[data-group="curve"] .group-check').check();
  await expect.poll(async () => Buffer.compare(await viewer.screenshot(), shot0) !== 0).toBe(true);
  // save the look → "Tuyos" › "Mis estilos"
  await editor.locator('[data-testid="save-preset"]').click();
  await page.keyboard.type('Caballos');
  await page.keyboard.press('Enter');
  await page.locator('[data-text-section="mine"]').click();
  await page.locator('[data-text-cat="presets"]').click();
  await expect(page.locator('.text-panel .te-tile', { hasText: 'Caballos' })).toBeVisible();
  // Burbuja and Efectos (drawn by the real renderer)
  await editor.locator('[data-text-sub="bubble"]').click();
  await editor.locator('[data-tile="thought"]').click();
  await expect(editor.locator('[data-tile="thought"]')).toHaveClass(/active/);
  await editor.locator('[data-text-sub="effects"]').click();
  await editor.locator('[data-tile="neon"]').click();
  await expect(editor.locator('[data-tile="neon"]')).toHaveClass(/active/);
  // Animación: entrance, exit and loop
  await editor.locator('[data-text-main="anim"]').click();
  for (const [kind, id] of [
    ['in', 'typewriter'],
    ['out', 'fade'],
    ['loop', 'wave'],
  ]) {
    await editor.locator(`[data-anim-kind="${kind}"]`).click();
    await editor.locator(`[data-tile="${id}"]`).click();
    await expect(editor.locator(`[data-tile="${id}"]`)).toHaveClass(/active/);
  }
  // Texto a voz: the bank of voices (downloads only when used)
  await editor.locator('[data-text-main="tts"]').click();
  expect(await editor.locator('.tts-voice').count()).toBeGreaterThan(4);
  await expect(editor.locator('[data-testid="tts-make"]')).toBeEnabled();
  // nothing is requested from Google Fonts
  expect(await page.evaluate(() => [...document.querySelectorAll('link')].some((l) => l.href.includes('googleapis')))).toBe(false);
});

test('tracking: draw a box on the viewer, the text follows it (position keyframes), and it can be removed', async () => {
  const editor = page.locator('.panel.right .text-editor');
  const clip = page.locator('.tl-clip.text.selected');
  // the text of the test before is selected and the playhead is inside it
  await editor.locator('[data-text-main="track"]').click();
  await editor.locator('[data-tile="track-object"]').click();
  await expect(page.locator('[data-testid="track-box"]')).toBeVisible();
  await editor.locator('[data-testid="track-start"]').click();
  await expect(page.locator('[data-testid="track-box"]')).toHaveCount(0);
  await expect(editor.getByText(/Quitar seguimiento|Stop following/)).toBeVisible({ timeout: 60_000 });
  expect(await clip.locator('.kf').count()).toBeGreaterThan(1);
  await editor.getByText(/Quitar seguimiento|Stop following/).click();
  await expect(editor.locator('[data-tile="track-none"]')).toHaveClass(/active/);
});

test('phone: zooming the timeline keeps the moment under the fingers; the ◆ button shows + / −', async () => {
  await page.setViewportSize({ width: 412, height: 900 });
  await expect(page.locator('.m-home, .mt-playhead').first()).toBeVisible();
  if (await page.locator('.m-home').isVisible()) (await page.locator('.m-home-row:has(.m-row-thumbs > *)').first().click(), await page.locator('.m-pcell').first().click());
  const jobs = page.locator('.export-jobs .ej-row .icon-btn.sm');
  while (await jobs.count()) await jobs.last().click();
  const clip = page.locator('.mt-row.main .mt-clip').first();
  await expect(clip).toBeVisible();
  const head = (await page.locator('.mt-playhead').boundingBox())!;
  // put the playhead a bit inside the first clip
  const c0 = (await clip.boundingBox())!;
  await page.locator('.mt').evaluate((el, dx) => {
    el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true }));
    el.scrollLeft += dx;
    window.dispatchEvent(new TouchEvent('touchend', { bubbles: true }));
  }, c0.x + 40 - head.x);
  await page.waitForTimeout(400);
  // zoom (ctrl + wheel = the same as a pinch) with the pointer over a point of the clip, away from the playhead
  const b0 = (await clip.boundingBox())!;
  const x = Math.min(b0.x + b0.width - 10, head.x + 90);
  const frac0 = (x - b0.x) / b0.width;
  await page.mouse.move(x, b0.y + b0.height / 2);
  await page.keyboard.down('Control');
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -60);
  await page.keyboard.up('Control');
  await page.waitForTimeout(400);
  const b1 = (await clip.boundingBox())!;
  expect(b1.width).toBeGreaterThan(b0.width * 1.5);
  expect(Math.abs((x - b1.x) / b1.width - frac0) * b1.width).toBeLessThan(4); // the same moment is still under the pointer
  // ◆+ adds a keyframe at the playhead, ◆− (on one) removes it
  const cb = (await clip.boundingBox())!;
  await page.mouse.click(head.x - 10, cb.y + cb.height - 8); // (clip.click would scroll the wide clip first)
  await expect(page.locator('.mt-row.main .mt-clip.sel')).toHaveCount(1); // the clip under the playhead
  const key = page.locator('.m-key');
  await expect(key).toHaveAttribute('data-key-state', 'add');
  await key.click();
  await expect(key).toHaveAttribute('data-key-state', 'remove');
  await key.click();
  await expect(key).toHaveAttribute('data-key-state', 'add');
  await page.setViewportSize({ width: 1440, height: 900 });
});

test('computers: dragging the playhead over a 4K video keeps full quality (sharp decoded frames, not the small cache)', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press('Escape');
  const mediaTab = page.locator('[data-left-tab="media"]');
  if (!(await mediaTab.getAttribute('class'))?.includes('active')) await mediaTab.click(); // (a click on the open tab hides the panel)
  await page.locator('.panel-body input[type=file]').first().setInputFiles([testClip('detail4k.mp4')]);
  const item = page.locator('[data-media-id]', { hasText: 'detail4k' });
  await expect(item).toBeVisible({ timeout: 30_000 });
  await item.dblclick();
  const clip = page.locator('.tl-track.main .tl-clip', { hasText: 'detail4k' });
  await expect(clip).toBeVisible();
  await page.locator('.timeline [title^="Ajustar a la ventana"], .timeline [title^="Fit"]').first().click();
  const b = (await clip.boundingBox())!;
  const ruler = (await page.locator('.tl-ruler').boundingBox())!;
  const y = ruler.y + ruler.height / 2;
  // its scrub cache (small pictures for very fast drags) is ready, as it would be in a real project
  await expect.poll(() => page.evaluate(() => (window as unknown as { __orionScrubCache: { ready: number } }).__orionScrubCache.ready), { timeout: 60_000 }).toBeGreaterThan(0);
  // a normal drag across the clip (~1.5 s), like a person looking for a moment
  await page.evaluate(() => Object.assign((window as unknown as { __orionScrubStats: { live: number; cache: number } }).__orionScrubStats, { live: 0, cache: 0, liveWidth: 0 }));
  await page.mouse.move(b.x + 8, y);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++) {
    await page.mouse.move(b.x + 8 + ((b.width - 16) * i) / 30, y);
    await page.waitForTimeout(20);
  }
  // resting finger: the exact frame, as wide as the preview draws it
  await page.waitForTimeout(400);
  const stats = await page.evaluate(() => ({
    ...(window as unknown as { __orionScrubStats: { live: number; cache: number; liveWidth: number } }).__orionScrubStats,
    canvas: (document.querySelector('.preview canvas') as HTMLCanvasElement).width,
  }));
  await page.mouse.up();
  expect(stats.live + stats.cache).toBeGreaterThan(10);
  expect(stats.cache / (stats.live + stats.cache)).toBeLessThan(0.25); // the small cache pictures only for really fast moves
  expect(stats.liveWidth).toBeGreaterThanOrEqual(Math.min(2560, Math.max(480, stats.canvas)) * 0.9);
});

test('voice-over: a voice from a text without any text on screen (Audio › Voz en off), on computers and phones', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const audioTab = page.locator('[data-left-tab="audio"]');
  if (!(await audioTab.getAttribute('class'))?.includes('active')) await audioTab.click();
  await page.locator('[data-audio-kind="voice"]').click();
  await page.locator('[data-testid="voiceover-text"]').fill('Hola, esto es una voz en off');
  await expect(page.locator('[data-testid="voiceover-make"]')).toBeEnabled();
  expect(await page.locator('.voiceover .tts-voice').count()).toBeGreaterThan(4);
  // phones: its own tool in the bottom bar
  await page.setViewportSize({ width: 412, height: 900 });
  await expect(page.locator('.m-home, .mt-playhead').first()).toBeVisible();
  if (await page.locator('.m-home').isVisible()) (await page.locator('.m-home-row:has(.m-row-thumbs > *)').first().click(), await page.locator('.m-pcell').first().click());
  await expect(page.locator('.mt-playhead')).toBeVisible();
  if (await page.locator('.m-back').isVisible()) await page.locator('.m-back').click(); // the general tools
  await page.locator('.m-tool[data-tool="audio"]').click();
  await page.locator('.m-sheet [data-audio-kind="voice"]').click();
  await expect(page.locator('.m-sheet [data-testid="voiceover-text"]')).toBeVisible();
  await page.locator('.m-sheet-head .icon-btn').click();
  await page.setViewportSize({ width: 1440, height: 900 });
});

test('stickers: a big store in groups, searchable in any language, and "Mis stickers" keeps your own (WhatsApp WebP, PNG…)', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('.left-tab[data-left-tab="stickers"]').click();
  await page.locator('[data-sticker-section="memes"]').click();
  await expect.poll(() => page.locator('.sticker[data-sticker]').count()).toBeGreaterThan(40);
  // drawn by Leo (no download): sales, special days, creators, sports — and they stay editable
  await page.locator('[data-sticker-section="tienda"]').click();
  await expect.poll(() => page.locator('.sticker.design img').count()).toBeGreaterThan(15);
  const n0 = await page.locator('.tl-clip').count();
  await page.locator('.sticker.design[data-design="sale-block"]').click();
  await expect.poll(() => page.locator('.tl-clip').count()).toBe(n0 + 1);
  await page.locator('.tl-clip', { hasText: 'SALE' }).click({ position: { x: 6, y: 6 } });
  await expect(page.getByTestId('design-text')).toBeVisible();
  await page.getByTestId('design-text').fill('REBAJAS');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __orionDesignText?: string }).__orionDesignText), { timeout: 5000 }).toBe('REBAJAS');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Meta+z');
  await page.keyboard.press('Meta+z');
  await expect.poll(() => page.locator('.tl-clip').count()).toBe(n0);
  await page.locator('[data-sticker-section="fechas"]').click();
  await expect.poll(() => page.locator('.sticker.design').count()).toBeGreaterThan(20);
  // illustrations: people, characters, icons (categories)
  await page.locator('[data-sticker-section="chars"]').click();
  await expect(page.locator('[data-sticker-cat]').first()).toBeVisible();
  await page.locator('[data-sticker-section="icons"]').click();
  await expect(page.locator('[data-sticker-cat="g-deportes"]')).toBeVisible();
  // packs open into their categories
  await page.locator('[data-sticker-section="n"]').click();
  await expect(page.locator('[data-sticker-cat]').first()).toBeVisible();
  // search by name (Spanish or English words both work)
  await page.getByTestId('sticker-search').fill('balón');
  await expect.poll(() => page.locator('.sticker[data-sticker]').count()).toBeGreaterThan(3);
  await page.getByTestId('sticker-search').fill('fire');
  await expect.poll(() => page.locator('.sticker[data-sticker]').count()).toBeGreaterThan(3);
  await page.getByTestId('sticker-search').fill('');
  // your own
  await page.locator('[data-sticker-section="mine"]').click();
  await page.locator('.panel-body input[type=file]').first().setInputFiles([join(ROOT, 'public/icon.png')]);
  await expect(page.locator('.sticker-mine')).toHaveCount(1);
  await expect(page.locator('.sticker-mine img')).toBeVisible();
  const before = await page.locator('.tl-clip').count();
  await page.locator('.sticker-mine .sticker').click();
  await expect.poll(() => page.locator('.tl-clip').count()).toBe(before + 1);
  await page.keyboard.press('Meta+z');
  await page.locator('.sticker-mine .sticker-del').click();
  await expect(page.locator('.sticker-mine')).toHaveCount(0);
  await page.locator('.left-tab[data-left-tab="media"]').click();
});

test('«Avatar que habla»: a character lip-syncs to a clip of the project, linked to it, and changes its look', async () => {
  await page.locator('.left-tab[data-left-tab="stickers"]').click();
  await page.locator('[data-sticker-section="avatar"]').click();
  await expect(page.getByTestId('avatar-panel')).toBeVisible();
  await page.locator('[data-avatar-char="robot"]').click();
  await page.locator('[data-avatar-tab="voice"]').click();
  await page.locator('[data-avatar-source="clip"]').click();
  const voice = page.locator('.av-clip').first();
  await voice.click();
  const before = await page.locator('.tl-clip').count();
  await page.getByTestId('avatar-make').click();
  await expect.poll(() => page.locator('.tl-clip').count(), { timeout: 30_000 }).toBe(before + 1);
  const avatar = page.locator('.tl-clip', { hasText: 'Avatar' });
  await expect(avatar).toHaveCount(1);
  // the inspector shows the avatar's own panel; a new look makes a new picture (one undo step)
  await expect(page.locator('.panel.right [data-testid="avatar-panel"]')).toBeVisible();
  await page.locator('.panel.right [data-avatar-tab="expr"]').click();
  await page.locator('.panel.right [data-avatar-expr="happy"]').click();
  await expect(page.locator('.panel.right [data-avatar-expr="happy"]')).toHaveClass(/active/);
  await page.locator('.left-tab[data-left-tab="media"]').click();
});
