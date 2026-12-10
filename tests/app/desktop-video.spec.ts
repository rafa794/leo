import { expect, test, type Page } from '@playwright/test';
import {
  clipsState,
  close,
  desktopVideoProject,
  expectPictureChange,
  exportMp4,
  launch,
  media,
  noErrors,
  reloadProject,
  selected,
  state,
  waitOrion,
  type Ctx,
} from './helpers';

/** Computers, video editing: timeline tools, clip tools, looks, transitions, save / reload, export. */
test.describe.configure({ mode: 'serial' });

let c: Ctx;
let page: Page;
test.beforeAll(async () => {
  c = await launch('desktop');
  page = c.page;
  await desktopVideoProject(page, [media('e2e.mp4'), media('e2e2.mp4')]);
  await waitOrion(page);
});
test.afterAll(() => close(c));

// ---- helpers ---------------------------------------------------------------------------------------------------
const clips = () => page.locator('.tl-clip');
const mainClips = () => state<Array<Record<string, any>>>(page, "(s) => s.clips.filter((c) => c.trackId === 'main').sort((a, b) => a.start - b.start)");
const snap = () => state<string>(page, '(s) => JSON.stringify({ c: s.clips, t: s.tracks })');
const seek = (t: number) => page.evaluate((t) => (window as any).__orion.player.seek(t), t);
const pause = () => page.waitForTimeout(250);
/** select the n-th main clip: through the store, then a real click on its timeline box (opens the inspector) */
async function pick(n = 0) {
  const id = (await mainClips())[n].id as string;
  await page.evaluate((id) => (window as any).__orion.store.getState().select([id]), id);
  await page.locator('.tl-clip.selected').first().click({ position: { x: 12, y: 20 } });
  await expect.poll(async () => (await selected(page))?.id).toBe(id);
  return id;
}
/** right-click the selected clip and choose a menu entry */
async function menu(label: string | RegExp, id?: string) {
  if (id) await page.evaluate((id) => (window as any).__orion.store.getState().select([id]), id);
  await page.locator('.tl-clip.selected').first().click({ button: 'right', position: { x: 12, y: 20 } });
  await page.locator('.ctx-menu .ctx-item').filter({ has: page.locator('.ctx-label', { hasText: label }) }).first().click();
}
const inspTab = (id: string) => page.locator(`.panel.right .main-tabs button[data-main-tab="${id}"]`).click();
const prop = (label: string) => page.locator('.panel.right .prop', { has: page.locator('.prop-head span', { hasText: new RegExp(`^${label}$`) }) }).first();
async function setNum(label: string, v: string) {
  const i = prop(label).locator('.num input');
  await i.fill(v);
  await i.press('Enter');
}
/** one ⌘Z brings back exactly `before` */
async function undoTo(before: string) {
  await page.keyboard.press('Meta+z');
  await expect.poll(snap).toBe(before);
}

// ---- tests -----------------------------------------------------------------------------------------------------
test('import + add to timeline put both clips on the main track', async () => {
  const m = await mainClips();
  expect(m).toHaveLength(2);
  expect(m[1].start).toBeCloseTo(m[0].start + m[0].duration, 2);
  expect(await state<number>(page, '(s) => s.media.length')).toBe(2);
});

test('split at the playhead (toolbar), undo, redo', async () => {
  const id = await pick(0);
  const before = await snap();
  await seek(3);
  await page.getByTitle(/^Cortar en el cursor \(/).click();
  await expect.poll(async () => (await mainClips()).length).toBe(3);
  await undoTo(before);
  await page.keyboard.press('Meta+Shift+z');
  await expect.poll(async () => (await mainClips()).length).toBe(3);
  await page.keyboard.press('Meta+z');
  expect((await mainClips())[0].id).toBe(id);
});

test('Borrar antes / después de la aguja trims the clip at the playhead', async () => {
  await pick(0);
  const d0 = (await mainClips())[0].duration;
  const before = await snap();
  await seek(4);
  await page.getByTitle(/^Borrar lo de después de la aguja/).click();
  await expect.poll(async () => (await mainClips())[0].duration).toBeCloseTo(4, 1);
  await undoTo(before);
  await pick(0);
  await seek(2);
  await page.getByTitle(/^Borrar lo de antes de la aguja/).click();
  await expect.poll(async () => (await mainClips())[0].duration).toBeCloseTo(d0 - 2, 1);
  expect((await mainClips())[0].trimStart).toBeCloseTo(2, 1);
  await undoTo(before);
});

test('duplicate, delete, copy-paste and cut (⌘X) change the clips; undo restores each', async () => {
  await pick(0);
  let before = await snap();
  await page.getByTitle(/^Duplicar \(/).click();
  await expect.poll(async () => (await clipsState(page)).length).toBe(3);
  await undoTo(before);

  await pick(1);
  before = await snap();
  await page.getByTitle(/^Borrar \(/).first().click();
  await expect.poll(async () => (await clipsState(page)).length).toBe(1);
  await undoTo(before);

  await pick(1);
  before = await snap();
  await menu(/^Copiar$/);
  await seek(0.5);
  await menu(/^Pegar$/);
  await expect.poll(async () => (await clipsState(page)).length).toBe(3);
  await undoTo(before);

  await pick(1);
  before = await snap();
  await page.keyboard.press('Meta+x');
  await expect.poll(async () => (await clipsState(page)).length).toBe(1);
  await undoTo(before);
});

test('freeze frame (3 s) inserts a still clip', async () => {
  test.setTimeout(120_000);
  await pick(0);
  const before = await snap();
  const total = await state<number>(page, '(s) => Math.max(...s.clips.map((c) => c.start + c.duration))');
  await seek(2);
  await menu('Congelar fotograma');
  await expect.poll(() => state<number>(page, '(s) => Math.max(...s.clips.map((c) => c.start + c.duration))'), { timeout: 60_000 }).toBeGreaterThan(total + 2.5);
  expect((await mainClips()).some((m) => m.type === 'image')).toBe(true);
  await undoTo(before);
});

test('reverse makes a reversed copy of the clip', async () => {
  test.setTimeout(240_000);
  const id = await pick(1);
  const before = await snap();
  await menu('Revertir (hacia atrás)');
  await expect.poll(async () => (await clipsState(page)).find((x) => x.id === id)?.reversedFrom, { timeout: 200_000 }).toBeTruthy();
  await undoTo(before);
});

test('extract audio + unlink: a separate audio clip, then no longer linked', async () => {
  const id = await pick(1);
  const before = await snap();
  await menu(/^Separar audio$/);
  await expect.poll(async () => (await clipsState(page)).filter((x) => x.type === 'audio').length).toBe(1);
  expect((await clipsState(page)).find((x) => x.id === id)?.muted).toBe(true);
  const linked = await state<boolean>(page, `(s) => !!s.clips.find((c) => c.id === '${id}').linkId`);
  if (linked) {
    await pick(1);
    await menu(/^Desvincular$/);
    await expect.poll(() => state<boolean>(page, `(s) => !!s.clips.find((c) => c.id === '${id}').linkId`)).toBe(false);
    await page.keyboard.press('Meta+z');
  }
  await undoTo(before);
});

test('speed chip 2x halves the duration; speed curve turns the clip into curved pieces', async () => {
  await pick(1);
  const d = (await selected(page))!.duration as number;
  let before = await snap();
  await inspTab('speed');
  await page.locator('.panel.right .chip', { hasText: /^2x$/ }).click();
  await expect.poll(async () => (await selected(page))?.speed).toBe(2);
  expect((await mainClips())[1].duration).toBeCloseTo(d / 2, 1);
  await undoTo(before);

  await pick(1);
  before = await snap();
  await inspTab('speed');
  await page.locator('.panel.right [data-testid="vt-curve"] [data-curve]').first().click();
  await expect.poll(async () => (await mainClips())[1].speedCurve, { timeout: 30_000 }).toBeTruthy();
  await page.keyboard.press('Meta+z');
  await expect.poll(async () => (await mainClips())[1].speedCurve).toBeFalsy();
});

test('volume slider changes the clip volume', async () => {
  await pick(1);
  const before = await snap();
  await inspTab('audio');
  await setNum('Volumen', '50');
  await expect.poll(async () => (await selected(page))?.volume).toBeCloseTo(0.5, 2);
  await undoTo(before);
});

test('transform: scale, position and rotate change the picture; keyframes add and move', async () => {
  await pick(0);
  await seek(1);
  await pause();
  const before = await snap();
  await inspTab('video');
  await expectPictureChange(page, () => setNum('Escala', '50'));
  await setNum('Posición X', '20');
  await setNum('Girar', '30');
  const t = (await selected(page))!.transform as Record<string, number>;
  expect(t.scale).toBeCloseTo(0.5, 2);
  expect(t.x).toBeCloseTo(0.2, 2);
  expect(t.rotation).toBeCloseTo(30, 1);

  // keyframe on the transform group, at 1 s
  await prop('Escala').locator('.kb').click();
  await expect.poll(async () => Object.keys(((await selected(page))?.keyframes ?? {}) as object).length).toBeGreaterThan(0);
  const id = (await selected(page))!.id as string;
  const keyTimes = () => state<number[]>(page, `(s) => { const k = s.clips.find((c) => c.id === '${id}').keyframes || {}; return [...new Set(Object.values(k).flat().map((x) => +x.t.toFixed(3)))]; }`);
  const [k0] = await keyTimes();
  await page.evaluate(([id, k]) => (window as any).__orion.store.getState().moveKeys(id, k, k + 1), [id, k0] as const);
  await expect.poll(async () => (await keyTimes())[0]).toBeCloseTo(k0 + 1, 2);
  // undo everything back to the start of this test
  for (let i = 0; i < 12 && (await snap()) !== before; i++) await page.keyboard.press('Meta+z');
  expect(await snap()).toBe(before);
});

test('crop 1:1 and format 9:16 + blurred background', async () => {
  await pick(0);
  await seek(1);
  const before = await snap();
  await inspTab('video');
  await expectPictureChange(page, () => page.locator('.panel.right .chip', { hasText: /^1:1$/ }).click());
  expect((await selected(page))?.crop).toBeTruthy();
  await undoTo(before);

  const s0 = await state<{ width: number; height: number }>(page, '(s) => s.settings');
  const fmt = page.locator('.topbar select.input').first();
  const portrait = await fmt.locator('option', { hasText: /9:16/ }).first().getAttribute('value');
  await fmt.selectOption(portrait!);
  await expect.poll(() => state<boolean>(page, '(s) => s.settings.height > s.settings.width')).toBe(true);
  await pick(0);
  await inspTab('video');
  await expectPictureChange(page, () => page.locator('.panel.right .cbg-circle[data-bg="blur"]').first().click());
  expect(await state<string>(page, '(s) => s.settings.bgStyle')).toBe('blur');
  await page.evaluate((s0) => (window as any).__orion.store.getState().setSettings({ width: s0.width, height: s0.height, bgStyle: 'color' }), s0);
});

test('overlay track + «Intercambiar con el clip principal»', async () => {
  const before = await snap();
  const mid = await state<string>(page, '(s) => s.media[1].id');
  await page.evaluate((mid) => (window as any).__orion.store.getState().addMediaClip(mid, { start: 1, overlay: true }), mid);
  const ov = () => state<Array<Record<string, any>>>(page, "(s) => s.clips.filter((c) => c.trackId !== 'main' && c.type === 'video')");
  await expect.poll(async () => (await ov()).length).toBe(1);
  const ovId = (await ov())[0].id;
  await page.evaluate((id) => (window as any).__orion.store.getState().select([id]), ovId);
  const mainMedia0 = (await mainClips()).find((m) => m.start <= 1 && m.start + m.duration > 1)!.mediaId;
  await menu('Intercambiar con el clip principal', ovId);
  // ids stay on their tracks, the pictures (mediaId) swap
  await expect.poll(async () => (await clipsState(page)).find((x) => x.id === ovId)?.mediaId).toBe(mainMedia0);
  await page.keyboard.press('Meta+z');
  await page.keyboard.press('Meta+z');
  await expect.poll(snap).toBe(before);
});

test('compound clip (⌥G / Crear clip combinado) and undo', async () => {
  const before = await snap();
  await page.evaluate(() => {
    const s = (window as any).__orion.store.getState();
    s.select(s.clips.filter((c: any) => c.trackId === 'main').map((c: any) => c.id));
  });
  await page.getByTitle(/^Crear clip combinado/).click();
  await expect.poll(async () => (await mainClips()).map((m) => m.type)).toEqual(['compound']);
  await undoTo(before);
});

test('mask: Rectángulo is set and moves (pixels: see fixme)', async () => {
  await pick(0);
  await seek(1);
  const before = await snap();
  await inspTab('video');
  await page.locator('.panel.right button', { hasText: /^Máscara$/ }).first().click();
  await page.locator('.shape', { hasText: 'Rectángulo' }).click();
  await expect(page.locator('.mask-overlay .mask-shape')).toHaveCount(1);
  expect((await selected(page))?.mask).toBeTruthy();
  await setNum('Posición X', '100');
  await expect.poll(async () => ((await selected(page))?.mask as any)?.x).toBeCloseTo(1, 2);
  await page.keyboard.press('Meta+z');
  await undoTo(before);
});
// BUG (dist of 10 Dec): the WebGL colour pass fails to compile — console «Leo: WebGL color pass disabled
// ERROR: 0:17: 'mS' : redefinition» (src/lib/gl.ts declares `uniform vec3 mS[3]` (colour match, l.31) AND
// `uniform vec2 mS` (mask, l.35)). So filters, effects and masks are set in the clip but never drawn (viewer, tile
// previews; probably the export too). The pixel checks below wait for that fix.
test.fixme('filter «Noir», effect «Negativo» and a mask change the viewer pixels (GL shader bug: mS redefined)', async () => {
  // re-enable: expectPictureChange around look[data-look=noir], look[data-look=invert], mask Posición X 100
});

test('animation in / out', async () => {
  await pick(0);
  const before = await snap();
  await inspTab('anim');
  await page.locator('.panel.right .shape', { hasText: /Fundido/ }).first().click();
  await expect.poll(async () => ((await selected(page))?.animIn as any)?.name).toBe('fade');
  await page.locator('.panel.right button', { hasText: /^Salida$/ }).click();
  await page.locator('.panel.right .shape', { hasText: /Acercar/ }).first().click();
  await expect.poll(async () => ((await selected(page))?.animOut as any)?.name).toBe('zoom-in');
  await page.keyboard.press('Escape').catch(() => {});
  await page.evaluate(() => (window as any).__orion.player.pause());
  await page.keyboard.press('Meta+z');
  await undoTo(before);
});

test('adjust: Saturación changes the picture', async () => {
  await pick(0);
  await seek(1);
  await pause();
  const before = await snap();
  await inspTab('adjust');
  const row = page.locator('.panel.right .prop', { has: page.locator('.prop-head span', { hasText: /^Saturación$/ }) }).first();
  await expectPictureChange(page, async () => {
    await row.locator('.num input').fill('-100');
    await row.locator('.num input').press('Enter');
    await expect.poll(async () => JSON.stringify((await selected(page))?.adjust)).toMatch(/-100/);
    await seek(1.05);
  });
  await undoTo(before);
});

test('filter and effect are set on the clip (pixels: see fixme); «Desenfoque de movimiento» sets an echo effect', async () => {
  await pick(0);
  await seek(1);
  await pause();
  let before = await snap();
  await inspTab('filters');
  await page.locator('.panel.right .chip', { hasText: /^Blanco y negro$/ }).click();
  await page.locator('.panel.right .look[data-look="noir"]').click();
  await expect.poll(async () => (await selected(page))?.lut).toBeTruthy();
  await undoTo(before);

  await pick(0);
  before = await snap();
  await inspTab('effects');
  await page.locator('.panel.right .chip', { hasText: /^Todos$/ }).click().catch(() => {});
  await page.locator('.panel.right .look[data-look="invert"]').click();
  await expect.poll(async () => ((await selected(page))?.effect as any)?.id).toBe('invert');
  await undoTo(before);

  await pick(0);
  await inspTab('effects');
  before = await snap();
  await page.locator('.panel.right .look[data-look="motionecho"]').click();
  await expect.poll(async () => ((await selected(page))?.effect as any)?.id).toBeTruthy();
  await expect(page.locator('.panel.right .prop-head span', { hasText: /^Dirección$/ })).toBeVisible();
  await page.locator('.panel.right .chip', { hasText: /^Tres$/ }).click();
  await expect.poll(async () => ((await selected(page))?.effect as any)?.times).toBe(3);
  await page.keyboard.press('Meta+z');
  await undoTo(before);
});

test('transition between the two main clips (Transiciones tab)', async () => {
  const id = await pick(0);
  const before = await snap();
  await page.locator('.left-tab[data-left-tab="transitions"]').click();
  await page.locator('.tr-item .tr-pick').first().click();
  await expect.poll(async () => (await clipsState(page)).find((x) => x.id === id)?.transition).toBeTruthy();
  await undoTo(before);
  await page.locator('.left-tab[data-left-tab="media"]').click();
});

test('hide track and magnet toggle the track flags', async () => {
  const before = await snap();
  const eye = page.locator('.tl-head').first().getByTitle(/Ocultar pista/);
  await seek(1);
  await pause();
  await expectPictureChange(page, () => eye.click());
  await page.keyboard.press('Meta+z');
  await expect.poll(snap).toBe(before);
  // timeline magnet (snapping): a toolbar toggle (local state), on by default
  const magnet = page.getByTitle(/^Imán: ajustar/).first();
  await expect(magnet).toHaveClass(/active/);
  await magnet.click();
  await expect(magnet).not.toHaveClass(/active/);
  await magnet.click();
  await expect(magnet).toHaveClass(/active/);
});

test('a used tool (filter + speed) survives reload, and the project exports to MP4', async () => {
  test.setTimeout(400_000);
  await pick(1);
  await inspTab('speed');
  await page.locator('.panel.right .chip', { hasText: /^2x$/ }).click();
  await pick(0);
  await inspTab('filters');
  await page.locator('.panel.right .chip', { hasText: /^Blanco y negro$/ }).click();
  await page.locator('.panel.right .look[data-look="noir"]').click();
  await expect.poll(async () => (await selected(page))?.lut).toBeTruthy();
  await reloadProject(page);
  await expect(clips()).toHaveCount(2, { timeout: 30_000 });
  const m = await mainClips();
  expect(m[0].lut).toBeTruthy();
  expect(m[1].speed).toBe(2);
  await exportMp4(c, 'desktop-video', 5);
  noErrors(c);
});
