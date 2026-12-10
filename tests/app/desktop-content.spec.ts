// Computers: texts, shapes, stickers, music, voice-over, captions, translator — found where users find them.
import { expect, test, type Page } from '@playwright/test';
import { close, desktopVideoProject, exportMp4, launch, media, noErrors, reloadProject, state, undo, viewerPixels, pixelDiff, waitOrion, type Ctx } from './helpers';

test.describe.configure({ mode: 'serial' });
let c: Ctx;
let page: Page;

const tab = (id: string) => page.locator(`.left-tab[data-left-tab="${id}"]`);
const openTab = async (id: string) => {
  if (!(await tab(id).getAttribute('class'))?.includes('active')) await tab(id).click();
};
const count = (type: string) => state<number>(page, `(s) => s.clips.filter((c) => c.type === '${type}').length`);
const captions = () => state<number>(page, '(s) => s.clips.filter((c) => c.type === "text" && c.caption).length');
/** viewer at a moment where the texts are on screen */
const seek = (t: number) => page.evaluate((t) => (window as unknown as { __orion: { store: { getState(): { setTime?(t: number): void; seek?(t: number): void } } } }).__orion.store.getState().setTime?.(t), t);

test.beforeAll(async () => {
  c = await launch('desktop');
  page = c.page;
  await desktopVideoProject(page, [media('e2e.mp4')]);
  await waitOrion(page);
});
test.afterAll(() => close(c));

test('texts: add, type, template, effect, bubble, animation, font; undo removes', async () => {
  await page.keyboard.press('Escape');
  await seek(1);
  const n0 = await count('text');
  const before = await viewerPixels(page);
  await openTab('text');
  await page.locator('[data-text-section="add"]').click();
  await page.locator('.text-panel [data-tile="default-text"]').click();
  await expect.poll(() => count('text')).toBe(n0 + 1);
  const editor = page.locator('.panel.right .text-editor');
  await expect(editor.locator('[data-testid="text-input"]')).toBeFocused();
  await page.keyboard.type('Hola Leo');
  await expect.poll(async () => pixelDiff(await viewerPixels(page), before)).toBeGreaterThan(0.5);
  await expect.poll(() => state<string>(page, '(s) => s.clips.find((c) => c.id === s.selectedIds[0])?.text')).toBe('Hola Leo');
  // font, bubble, effect, animation → stored on the clip
  await editor.locator('[data-text-main="text"]').click();
  await editor.locator('[data-text-sub="basic"]').click();
  await editor.locator('[data-testid="font-select"]').click();
  await editor.locator('[data-font-cat="A mano"]').click();
  await editor.locator('[data-font="Pacifico"]').click();
  await expect(editor.locator('[data-testid="font-select"]')).toHaveText(/Pacifico/);
  await editor.locator('[data-text-sub="bubble"]').click();
  await editor.locator('[data-tile="thought"]').click();
  await expect(editor.locator('[data-tile="thought"]')).toHaveClass(/active/);
  await editor.locator('[data-text-sub="effects"]').click();
  await editor.locator('[data-tile="neon"]').click();
  await expect(editor.locator('[data-tile="neon"]')).toHaveClass(/active/);
  await editor.locator('[data-text-main="anim"]').click();
  await editor.locator('[data-anim-kind="in"]').click();
  await editor.locator('[data-tile="typewriter"]').click();
  await expect(editor.locator('[data-tile="typewriter"]')).toHaveClass(/active/);
  const style = await state<string>(page, '(s) => JSON.stringify(s.clips.find((c) => c.id === s.selectedIds[0]))');
  expect(style).toContain('Pacifico');
  // templates and effects from the left panel add new texts
  await page.locator('[data-text-section="templates"]').click();
  await page.locator('.text-panel .te-tile').first().click();
  await expect.poll(() => count('text')).toBe(n0 + 2);
  await page.locator('[data-text-section="effects"]').click();
  await page.locator('.text-panel .te-tile').nth(2).click();
  await expect.poll(() => count('text')).toBe(n0 + 3);
  await undo(page);
  await expect.poll(() => count('text')).toBe(n0 + 2);
  noErrors(c);
});

test('shapes: a vector shape is added from Stickers and can be undone', async () => {
  await openTab('stickers');
  const n0 = await count('text');
  await page.locator('[data-sticker-section="formas"]').click();
  await expect(page.getByTestId('vector-shapes')).toBeVisible();
  await page.locator('[data-testid="vector-shapes"] [data-shape]').first().click();
  await expect.poll(() => count('text')).toBe(n0 + 1);
  await undo(page);
  await expect.poll(() => count('text')).toBe(n0);
});

test('stickers: a designed sticker adds a clip; undo removes it', async () => {
  await openTab('stickers');
  await page.locator('[data-sticker-section="tienda"]').click();
  const n0 = (await state<unknown[]>(page, '(s) => s.clips')).length;
  await page.locator('.sticker.design[data-design="sale-block"]').click();
  await expect.poll(async () => (await state<unknown[]>(page, '(s) => s.clips')).length).toBe(n0 + 1);
  await undo(page);
  await expect.poll(async () => (await state<unknown[]>(page, '(s) => s.clips')).length).toBe(n0);
  await page.locator('.sticker.design[data-design="sale-block"]').click(); // keep one for export
  await expect.poll(async () => (await state<unknown[]>(page, '(s) => s.clips')).length).toBe(n0 + 1);
});

test('music: import beats.wav (Audio › Música › Tuyos), add it to an audio track; volume + fades; undo', async () => {
  const m0 = await state<number>(page, '(s) => s.media.length');
  await openTab('audio');
  await page.locator('.lib-panel .segmented button', { hasText: 'Música' }).click();
  await page.locator('[data-music-section="mine"]').first().click();
  await page.locator('.lib-panel input[type=file]').first().setInputFiles(media('beats.wav'));
  await openTab('media');
  await expect(page.locator('[data-media-id]')).toHaveCount(m0 + 1, { timeout: 60_000 });
  const n0 = await count('audio');
  await page.locator('[data-media-id]', { hasText: 'beats' }).first().dblclick();
  await expect.poll(() => count('audio')).toBe(n0 + 1);
  await page.locator('.tl-clip.audio').first().click({ position: { x: 10, y: 10 } });
  await expect.poll(() => state<string>(page, '(s) => s.clips.find((c) => c.id === s.selectedIds[0])?.type')).toBe('audio');
  const set = (k: string, v: number) =>
    page.evaluate(([k, v]) => {
      const s = (window as unknown as { __orion: { store: { getState(): { checkpoint(): void; updateClip(id: string, p: object): void; selectedIds: string[] } } } }).__orion.store.getState();
      s.checkpoint();
      s.updateClip(s.selectedIds[0], { [k]: v });
    }, [k, v] as const);
  // the sliders exist in the inspector
  await expect(page.locator('.panel.right .prop', { hasText: 'Volumen' }).first()).toBeVisible();
  await expect(page.locator('.panel.right .prop', { hasText: 'Aparición progresiva' }).first()).toBeVisible();
  await set('volume', 0.5);
  await set('fadeIn', 1);
  const sel = () => state<{ volume: number; fadeIn: number }>(page, '(s) => s.clips.filter((c) => c.type === "audio").pop()');
  expect((await sel()).fadeIn).toBe(1);
  await undo(page);
  expect((await sel()).fadeIn ?? 0).toBe(0);
  expect((await sel()).volume).toBe(0.5);
});

test('music library and sound effects show a list', async () => {
  test.fixme(true, 'music catalogue / Freesound results come from the internet; not checked offline');
});

test('text-to-speech (Texto › Texto a voz) creates an audio clip', async () => {
  test.setTimeout(300_000);
  test.fixme(true, 'TTS downloads a voice model (internet, ~60 MB); only the panel is covered in app.spec.ts');
});

test('voice recording panel', async () => {
  test.fixme(true, 'needs a microphone (getUserMedia); not drivable in headless Electron');
});

test('captions: auto-subtitles from the voice, then edit one caption; undo', async () => {
  test.setTimeout(300_000);
  await openTab('captions');
  await page.locator('.panel-body .btn.primary.block', { hasText: /Generar subtítulos|Volver a generar/ }).click();
  await expect.poll(captions, { timeout: 280_000 }).toBeGreaterThan(0);
  const cap = page.locator('.tl-clip.caption').first();
  await cap.click({ position: { x: 5, y: 5 } });
  const input = page.locator('.panel.right [data-testid="text-input"]');
  if (await input.count()) {
    await input.fill('Subtítulo editado');
    await expect.poll(() => state<boolean>(page, '(s) => s.clips.some((c) => c.caption && c.text === "Subtítulo editado")')).toBe(true);
  }
  noErrors(c);
});

test('translator panel: opens, languages and button', async () => {
  await openTab('translate');
  await expect(page.locator('.translate-video')).toBeVisible();
  await expect(page.locator('.translate-video .btn.block')).toBeVisible();
  test.info().annotations.push({ type: 'note', description: 'running the translation needs a ~110 MB model download; not run' });
});

test('reload keeps texts, sticker, audio; export with text + music', async () => {
  test.setTimeout(300_000);
  const before = await state<string[]>(page, '(s) => s.clips.map((c) => c.type).sort()');
  await reloadProject(page);
  // the reload lands on the start screen: «Seguir editando» opens the autosaved project
  if (await page.locator('.home-card').first().isVisible().catch(() => false)) await page.getByText('Seguir editando').first().click();
  await expect(page.locator('.topbar .btn.primary')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => state<string[]>(page, '(s) => s.clips.map((c) => c.type).sort()'), { timeout: 30_000 }).toEqual(before);
  expect(before).toContain('audio');
  expect(before).toContain('text');
  await exportMp4(c, 'content', 1);
  noErrors(c);
});
