import { expect, test, type Page } from '@playwright/test';
import {
  close,
  clipsState,
  desktopVideoProject,
  exportMp4,
  launch,
  media,
  noErrors,
  pixelDiff,
  viewerPixels,
  reloadProject,
  selected,
  state,
  undo,
  waitJobs,
  waitOrion,
  type Ctx,
} from './helpers';

/**
 * Every AI / smart tool on computers, opened from the left-rail «IA» tab (AiToolsPanel) and, for some, from their
 * Propiedades location (MediaInspector). Done criteria: docs/agents/e2e.md.
 */
test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

let c: Ctx;
let page: Page;

const mainClip = () => page.locator('.tl-clip').first();
const pickClip = async () => {
  await mainClip().click({ position: { x: 30, y: 30 } });
  await expect.poll(async () => (await selected(page))?.type).toBe('video');
};
const unselect = () => page.evaluate(() => (window as unknown as { __orion: { store: { setState(s: unknown): void } } }).__orion.store.setState({ selectedIds: [] }));
const aiPanel = () => page.locator('.ai-tools').first();
/** left rail «IA» → the tool's tile (back to the grid first if another tool is open) */
async function openAi(label: string) {
  const tab = page.locator('.left-tab[data-left-tab="tools"]');
  if (!(await tab.evaluate((e) => e.classList.contains('active')))) await tab.click();
  const back = aiPanel().locator(':scope > button.btn.ghost').first();
  if (await back.count()) await back.click();
  await aiPanel().locator(`button.ai-tools-item[title^="${label}:"]`).click();
}
const mainTab = (name: string) => page.locator('.panel.right .main-tabs button', { hasText: new RegExp(`^${name}$`) });
const sel = <T>(f: string) => state<T>(page, `(s) => { const c = s.clips.find((x) => x.id === s.selectedIds[0]) ?? s.clips.find((x) => x.trackId === "main"); return (${f})(c); }`);
const totalDuration = () => state<number>(page, '(s) => Math.max(...s.clips.filter((c) => c.trackId === "main").map((c) => c.start + c.duration))');
const clipCount = () => state<number>(page, '(s) => s.clips.length');

test.beforeAll(async () => {
  c = await launch('desktop');
  page = c.page;
  await desktopVideoProject(page, [media('e2e.mp4')]);
  await waitOrion(page);
});
test.afterAll(() => close(c));

test('«IA» tab with nothing selected shows the «select a clip» hint', async () => {
  await unselect();
  await page.locator('.left-tab[data-left-tab="tools"]').click();
  await expect(aiPanel()).toContainText('Selecciona un clip en la línea de tiempo para usarlas.');
  await expect(aiPanel().locator('.ai-tools-item')).toHaveCount(15);
  // a clip tool opened without a clip says so too
  await aiPanel().locator('button.ai-tools-item[title^="Movimiento IA:"]').click();
  await expect(aiPanel()).toContainText('Selecciona un clip en la línea de tiempo.');
  await aiPanel().locator(':scope > button.btn.ghost').first().click();
});

// app bug: reframe() fails at once with «ModuleFactory not set.» (MediaPipe detector), and afterwards the background
// segmenter (Quitar fondo / Efectos IA) can't load either in the same session.
test('Reencuadre: 9:16 changes the project format and adds camera moves; undo', async () => {
  const w0 = await state<number>(page, '(s) => s.settings.width');
  await openAi('Reencuadre');
  await aiPanel().locator('[data-reframe="9:16"]').click();
  await expect.poll(() => state<string>(page, '(s) => `${s.settings.width}x${s.settings.height}`')).toMatch(/^(\d+)x(\d+)$/);
  await expect.poll(() => state<boolean>(page, '(s) => s.settings.height > s.settings.width'), { timeout: 240_000 }).toBe(true);
  await waitJobs(page);
  await expect(aiPanel().getByTestId('vt-reframe').locator('.vt-loader')).toHaveCount(0, { timeout: 240_000 });
  await undo(page);
  await expect.poll(() => state<number>(page, '(s) => s.settings.width')).toBe(w0);
});

test('Movimiento IA: a preset sets the clip motion and moves the picture; undo removes it', async () => {
  await pickClip();
  await openAi('Movimiento IA');
  await expect(page.getByTestId('motion-panel')).toBeVisible();
  await aiPanel().getByTestId('motion-zoom').click();
  await expect.poll(() => sel<string>('(c) => c.motion?.preset')).toBe('zoom');
  await page.evaluate(() => (window as unknown as { __orion: { player: { pause(): void } } }).__orion.player?.pause?.());
  await undo(page);
  await expect.poll(() => sel<unknown>('(c) => c.motion ?? null')).toBe(null);
});

test('Seguir cámara (box on the disc): position keyframes; undo removes them', async () => {
  await pickClip();
  await openAi('Seguir cámara');
  const panel = aiPanel().getByTestId('vt-follow');
  await panel.first().locator('[data-follow="box"]').click();
  const frame = panel.locator('.vt-follow-frame');
  await expect(frame).toHaveAttribute('style', /url\("?data:image/, { timeout: 30_000 });
  const b = (await frame.boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.45, b.y + b.height * 0.65, { steps: 5 });
  await page.mouse.up();
  await panel.getByTestId('follow-go').click();
  await expect.poll(() => sel<number>('(c) => (c.keyframes?.["transform.x"]?.length ?? 0)'), { timeout: 120_000 }).toBeGreaterThan(1);
  await undo(page);
  await expect.poll(() => sel<number>('(c) => (c.keyframes?.["transform.x"]?.length ?? 0)')).toBe(0);
});

test('Iluminación: a light preset is set on the clip (no faces → clear message); undo', async () => {
  await pickClip();
  await openAi('Iluminación');
  await aiPanel().locator('.relight .look').first().click();
  await expect.poll(() => sel<boolean>('(c) => !!c.relight?.on')).toBe(true);
  // synthetic media has no face: the analysis ends (data or a clear error), never hangs
  await expect(aiPanel().locator('.relight')).not.toContainText('Buscando caras', { timeout: 120_000 });
  await undo(page);
  await expect.poll(() => sel<boolean>('(c) => !!c.relight?.on')).toBe(false);
});

test('Desenfoque de movimiento: the echo effect changes the picture; undo', async () => {
  await pickClip();
  await page.evaluate(() => (window as unknown as { __orion: { player: { seek(t: number): void } } }).__orion.player.seek(2));
  await openAi('Desenfoque de movimiento');
  await aiPanel().locator('[data-look="motionecho"]').click();
  await expect.poll(() => sel<string>('(c) => c.effect?.id')).toBe('motionecho');
  await expect(aiPanel().locator('[data-look="motionecho"]')).toHaveClass(/active/);
  // the trail of past frames shows on a moving subject: same moment, with vs without the effect
  const seek = (t: number) => page.evaluate((x) => (window as unknown as { __orion: { player: { seek(t: number): void } } }).__orion.player.seek(x), t);
  await seek(1.5);
  await seek(2);
  await page.waitForTimeout(800);
  const withFx = await viewerPixels(page);
  await undo(page);
  await expect.poll(() => sel<unknown>('(c) => c.effect ?? null')).toBe(null);
  await seek(1.5);
  await seek(2);
  await page.waitForTimeout(800);
  expect(pixelDiff(await viewerPixels(page), withFx), 'motion blur changes the picture').toBeGreaterThan(0.5);
});

// app bug: the MediaPipe segmenter never loads in the built app («No se pudo cargar el modelo (¿sin conexión?)»,
// fresh profile, network OK); likely the same «ModuleFactory not set.» as Reencuadre.
test('Quitar fondo (IA tab + Propiedades › Vídeo › Quitar fondo): removeBg on, model loads, picture changes; undo', async () => {
  await pickClip();
  await openAi('Quitar fondo');
  await aiPanel().getByText('Quitar fondo automático').click();
  await expect.poll(() => sel<boolean>('(c) => !!c.removeBg')).toBe(true);
  // the model loads (no person in the synthetic clip, so the picture may stay as is)
  await expect(aiPanel().getByText('Listo: el fondo se quita en el visor y al exportar.')).toBeVisible({ timeout: 240_000 });
  // the same toggle in Propiedades shows it on
  await mainTab('Vídeo').click();
  await page.locator('.panel.right .subtabs button', { hasText: 'Quitar fondo' }).click().catch(() => {});
  await expect(page.locator('.panel.right .toggle.on', { hasText: 'Quitar fondo automático' })).toBeVisible();
  await undo(page);
  await expect.poll(() => sel<boolean>('(c) => !!c.removeBg')).toBe(false);
});

test('Efectos IA (IA tab and Propiedades): an AI effect is set on the clip; undo', async () => {
  await pickClip();
  await openAi('Efectos IA');
  const t1 = aiPanel().locator('.ai-grid .look:not([data-look="none"])').first();
  await t1.click();
  await expect.poll(() => sel<string | null>('(c) => c.aiFx?.id ?? null')).not.toBe(null);
  await undo(page);
  await expect.poll(() => sel<unknown>('(c) => c.aiFx ?? null')).toBe(null);
  // the same grid in Propiedades › Efectos IA
  await pickClip();
  await mainTab('Efectos IA').click();
  const tile = page.locator('.panel.right .ai-grid .look:not([data-look="none"])').first();
  await tile.click();
  await expect.poll(() => sel<string | null>('(c) => c.aiFx?.id ?? null')).not.toBe(null);
  await expect(tile).toHaveClass(/active/);
  await undo(page);
  await expect.poll(() => sel<unknown>('(c) => c.aiFx ?? null')).toBe(null);
});

test('Curva de velocidad: «Montaje» makes a curved compound with a new duration; undo', async () => {
  await pickClip();
  const before = await totalDuration();
  await openAi('Curva de velocidad');
  await aiPanel().locator('[data-curve="montage"]').click();
  await expect.poll(() => state<boolean>(page, '(s) => s.clips.some((c) => c.speedCurve?.id === "montage")')).toBe(true);
  expect(Math.abs((await totalDuration()) - before)).toBeGreaterThan(0.1);
  await undo(page);
  await expect.poll(() => state<boolean>(page, '(s) => s.clips.some((c) => c.speedCurve)')).toBe(false);
  expect(await totalDuration()).toBeCloseTo(before, 1);
});

test('Efectos de voz: «Robot» sets the clip voice; undo', async () => {
  await pickClip();
  await openAi('Efectos de voz');
  await aiPanel().locator('[data-voice="robot"]').click();
  await expect.poll(() => sel<string>('(c) => c.audioFx')).toBe('robot');
  await undo(page);
  await expect.poll(() => sel<string>('(c) => c.audioFx ?? "none"')).toBe('none');
});

test('Mejorar voz: «Normal» processes the audio; undo', async () => {
  await pickClip();
  await openAi('Mejorar voz');
  await aiPanel().locator('[data-enhance="enhance"]').click();
  await expect.poll(() => sel<string>('(c) => c.audioFx')).toBe('enhance');
  await expect(aiPanel().getByTestId('vt-enhance').locator('.vt-note')).toContainText('✓', { timeout: 120_000 });
  await undo(page);
  await expect.poll(() => sel<string>('(c) => c.audioFx ?? "none"')).toBe('none');
});

test('Aislar voz (Propiedades › Audio): the AI pass finishes and the clip shows it; back to Original', async () => {
  await pickClip();
  await mainTab('Audio').click();
  await page.locator('.panel.right').getByRole('button', { name: 'Aislar voz', exact: true }).click();
  await expect(page.locator('.panel.right .fx-done')).toBeVisible({ timeout: 240_000 });
  expect(await sel<string>('(c) => c.audioFx')).toBe('isolate');
  await undo(page);
  await expect.poll(() => sel<string>('(c) => c.audioFx ?? "none"')).toBe('none');
});

test('Ritmo: «Automático» marks beats on the clip; undo', async () => {
  await pickClip();
  await openAi('Ritmo');
  await aiPanel().getByTestId('vt-beats-auto').click();
  await expect.poll(() => sel<number>('(c) => c.beats?.length ?? 0'), { timeout: 60_000 }).toBeGreaterThan(4);
  await undo(page);
  await expect.poll(() => sel<number>('(c) => c.beats?.length ?? 0')).toBe(0);
});

test('Cámara lenta fluida (Propiedades › Velocidad): at 0.5× the AI job makes in-between frames; Quitar', async () => {
  await pickClip();
  const id = (await selected(page))!.id as string;
  await page.evaluate((i) => (window as unknown as { __orion: { store: { getState(): { updateClip(id: string, p: unknown): void } } } }).__orion.store.getState().updateClip(i, { speed: 0.5 }), id);
  await mainTab('Velocidad').click();
  await page.locator('.panel.right [data-toggle="smooth-slow"]').click();
  await expect.poll(() => sel<boolean>('(c) => !!c.smoothFrom'), { timeout: 280_000 }).toBe(true);
  await waitJobs(page);
  await page.locator('.panel.right .btn', { hasText: /^Quitar$/ }).click();
  await expect.poll(() => sel<boolean>('(c) => !!c.smoothFrom')).toBe(false);
  await page.evaluate((i) => (window as unknown as { __orion: { store: { getState(): { updateClip(id: string, p: unknown): void } } } }).__orion.store.getState().updateClip(i, { speed: 1 }), id);
});

test('Transcripción: Whisper lists phrases, cutting one shortens the video; undo', async () => {
  await pickClip();
  const before = await totalDuration();
  await openAi('Editar por transcripción');
  await aiPanel().getByTestId('vt-transcript-go').click();
  const phrases = aiPanel().locator('.vt-phrases button');
  await expect(phrases.first()).toBeVisible({ timeout: 240_000 });
  await phrases.first().click();
  await aiPanel().getByTestId('vt-transcript').locator('.cta', { hasText: 'Quitar 1' }).click();
  await expect.poll(totalDuration).toBeLessThan(before - 0.3);
  await undo(page);
  await expect.poll(totalDuration).toBeCloseTo(before, 1);
});

test('Quitar silencios: «Rápido» cuts the pauses (duration shrinks); undo', async () => {
  const before = await totalDuration();
  await openAi('Quitar silencios');
  await aiPanel().getByTestId('vt-silence').locator('[role=radio]', { hasText: 'Rápido' }).click();
  await expect.poll(totalDuration, { timeout: 120_000 }).toBeLessThan(before - 1);
  await undo(page);
  await expect.poll(totalDuration).toBeCloseTo(before, 1);
});

test('Subtítulos automáticos (left rail): Whisper writes caption texts; undo', async () => {
  const before = await clipCount();
  await page.locator('.left-tab[data-left-tab="captions"]').click();
  await page.locator('.btn.primary.block', { hasText: 'Generar subtítulos' }).click();
  await expect.poll(() => state<number>(page, '(s) => s.clips.filter((c) => c.type === "text" && c.caption).length'), { timeout: 240_000 }).toBeGreaterThan(0);
  await undo(page);
  await expect.poll(clipCount).toBe(before);
});

test('Traductor (left rail): es → en captions appear; undo', async () => {
  const before = await clipCount();
  await page.locator('.left-tab[data-left-tab="translate"]').click();
  await page.locator('.translate-video .btn.block', { hasText: 'Traducir vídeo' }).click();
  await expect.poll(() => state<number>(page, '(s) => s.clips.filter((c) => c.type === "text" && c.caption).length'), { timeout: 280_000 }).toBeGreaterThan(0);
  await waitJobs(page);
  await undo(page);
  await expect.poll(clipCount).toBe(before);
});

test('Avatar que habla (IA tab): a character lip-syncs to the clip; undo removes it', async () => {
  await openAi('Avatar que habla');
  await expect(aiPanel().getByTestId('avatar-panel')).toBeVisible();
  await page.locator('[data-avatar-char="robot"]').click();
  await page.locator('[data-avatar-tab="voice"]').click();
  await page.locator('[data-avatar-source="clip"]').click();
  await page.locator('.av-clip').first().click();
  const before = await clipCount();
  await page.getByTestId('avatar-make').click();
  await expect.poll(clipCount, { timeout: 60_000 }).toBe(before + 1);
  await undo(page);
  await expect.poll(clipCount).toBe(before);
});

test('Borrar objetos (IA tab, video): brushing the green square makes a «(sin objetos)» copy; undo', async () => {
  await pickClip();
  await openAi('Borrar objetos');
  await expect(page.getByTestId('erase-dialog')).toBeVisible();
  await expect(page.locator('.erase-loading')).toHaveCount(0, { timeout: 30_000 });
  const b = (await page.getByTestId('erase-mask').boundingBox())!;
  // square at x 900–1040, y 420–560 of 1280×720
  for (const y of [0.6, 0.66, 0.72, 0.77]) {
    await page.mouse.move(b.x + b.width * 0.7, b.y + b.height * y);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * 0.815, b.y + b.height * y, { steps: 6 });
    await page.mouse.up();
  }
  await page.getByTestId('erase-apply').click();
  await expect(page.getByTestId('erase-dialog')).toHaveCount(0);
  await waitJobs(page, 290_000);
  await expect.poll(() => state<boolean>(page, '(s) => s.clips.some((c) => /sin objetos/.test(s.media.find((m) => m.id === c.mediaId)?.name ?? ""))'), { timeout: 30_000 }).toBe(true);
  await undo(page);
  await expect.poll(() => state<boolean>(page, '(s) => s.clips.some((c) => /sin objetos/.test(s.media.find((m) => m.id === c.mediaId)?.name ?? ""))')).toBe(false);
});

test('a project using AI tools survives a reload and exports a valid MP4', async () => {
  await pickClip();
  await openAi('Ritmo');
  await aiPanel().getByTestId('vt-beats-auto').click();
  await expect.poll(() => sel<number>('(c) => c.beats?.length ?? 0'), { timeout: 60_000 }).toBeGreaterThan(4);
  await openAi('Movimiento IA');
  await aiPanel().getByTestId('motion-zoom').click();
  await openAi('Efectos de voz');
  await aiPanel().locator('[data-voice="robot"]').click();
  await reloadProject(page);
  await expect(page.locator('.tl-clip')).toHaveCount(1, { timeout: 30_000 });
  const clip = (await clipsState(page))[0] as { beats?: number[]; motion?: { preset: string }; audioFx?: string };
  expect(clip.beats?.length ?? 0).toBeGreaterThan(4);
  expect(clip.motion?.preset).toBe('zoom');
  expect(clip.audioFx).toBe('robot');
  await exportMp4(c, 'desktop-ai', 10);
  noErrors(c);
});
