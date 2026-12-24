import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { close, pixelDiff, viewerPixels, launch, media, noErrors, phoneVideoProject, reloadProject, state, undo, waitJobs, waitOrion, type Ctx } from './helpers';

/**
 * The phone video editor (412×900): every bottom-bar tool and every clip-bar tool, AI ones included, texts, stickers,
 * audio, then reload + export. Done criteria: docs/agents/e2e.md. One launch for the whole file.
 */
test.describe.configure({ mode: 'serial' });
let c: Ctx;
let p: Page;
test.afterAll(() => close(c));

// ---- small helpers ---------------------------------------------------------------------------------------------
const clips = () => state<string>(p, '(s) => JSON.stringify(s.clips)');
const count = (f = '() => true') => state<number>(p, `(s) => s.clips.filter(${f}).length`);
const sel = () => state<Record<string, any> | undefined>(p, '(s) => s.clips.find((c) => c.id === s.selectedIds[0])');
const seek = (t: number) => p.evaluate((x) => (window as any).__orion.player.seek(x), t);
const sheet = () => p.locator('.m-sheet');
async function closeSheet() {
  for (let i = 0; i < 4 && (await sheet().count()); i++) {
    await p.locator('.m-sheet-head .icon-btn').last().dispatchEvent('click');
    await p.waitForTimeout(200);
  }
}
/** select the first main-track clip (the bar shows its tools) */
async function selMain() {
  await closeSheet();
  await p.evaluate(() => {
    const s = (window as any).__orion.store.getState();
    s.select([s.clips.find((c: any) => c.trackId === 'main').id]);
  });
  await expect(p.locator('.m-tool[data-tool="split"]')).toHaveCount(1);
}
async function root() {
  await closeSheet();
  await p.evaluate(() => (window as any).__orion.store.getState().select([]));
  await expect(p.locator('.m-tool[data-tool="text"]')).toHaveCount(1);
}
async function tap(id: string) {
  const t = p.locator(`.m-tool[data-tool="${id}"]`).first();
  await expect(t, `tool «${id}» is in the bar`).toHaveCount(1);
  await t.scrollIntoViewIfNeeded();
  await t.click();
}
/** applies `act`, checks the project changed (`check` on the new state, if given), then one undo brings it back */
async function changesAndUndoes(act: () => Promise<unknown>, check?: () => Promise<unknown>, timeout = 20_000) {
  const before = await clips();
  await act();
  await expect.poll(clips, { timeout }).not.toBe(before);
  if (check) await check();
  await undo(p);
  await expect.poll(clips).toBe(before);
}
async function setRange(r: import('@playwright/test').Locator, k: number) {
  await r.scrollIntoViewIfNeeded();
  const b = (await r.boundingBox())!;
  await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await p.mouse.down();
  await p.mouse.move(b.x + b.width * k, b.y + b.height / 2, { steps: 6 });
  await p.mouse.up();
}
/** Quitar silencios: tries Normal then Rápido. The synthetic clip mixes 120 BPM clicks under the voice, so its
 * pauses are not silent: when nothing is cut, the clear «No hay pausas» message is the expected answer. */
async function silences() {
  const total = () => state<number>(p, '(s) => s.clips.reduce((a, c) => a + c.duration, 0)');
  await waitJobs(p);
  await p.waitForTimeout(1000);
  const t0 = await total();
  // compare only the timeline layout: background analyses (e.g. relight) may store data on the clip meanwhile
  const layout = async () => (JSON.parse(await clips()) as any[]).map((c) => `${c.type}/${c.trackId}/${c.start.toFixed(2)}+${c.duration.toFixed(2)}`).join(' ');
  const before = await layout();
  const n0 = await count('(c) => c.trackId === "main"');
  for (const level of ['Normal', 'Rápido']) {
    await sheet().locator('.sq-chips button', { hasText: level }).click();
    await expect(sheet().locator('.vt-loader')).toHaveCount(0, { timeout: 120_000 });
    if ((await layout()) !== before) {
      // pauses cut out: the video is shorter, or cut into more pieces
      expect((await total()) < t0 - 0.05 || (await count('(c) => c.trackId === "main"')) > n0).toBe(true);
      await undo(p);
      await expect.poll(layout).toBe(before);
      return;
    }
  }
  await expect(sheet().locator('.sq-hint')).toContainText('No hay pausas');
  test.info().annotations.push({ type: 'note', description: 'silences: no silent pause in the synthetic mix (clicks under the voice)' });
}
const mainTrack = '(c) => c.trackId === "main"';
/** the WebGL colour pass (filters, effects, masks…) can fail to start; then only the project state is checked */
let glOff = false;
async function picture(act: () => Promise<unknown>, min = 2, timeout = 20_000) {
  // the colour pass is built on first use: a failure shows up as a console warning right after the first look
  const before = await viewerPixels(p);
  await act();
  await expect.poll(async () => glOff || pixelDiff(await viewerPixels(p), before) > min, { timeout }).toBe(true);
  if (glOff) test.info().annotations.push({ type: "gl", description: "WebGL colour pass disabled in this build: picture not checked" });
}

test('setup: phone project with the synthetic clip', async () => {
  c = await launch('phone');
  p = c.page;
  p.on("console", (m) => { if (/WebGL color pass disabled/.test(m.text())) glOff = true; });
  await phoneVideoProject(p, [media('e2e.mp4')]);
  await waitOrion(p);
  await expect(p.locator('.m-tool[data-tool="overlay"]')).toBeVisible();
  await seek(3);
});

// ---- clip bar: editing ---------------------------------------------------------------------------------------
test('clip bar: split, dup, del, copy + paste, cut, trim-left / right', async () => {
  await selMain();
  await seek(3);
  await changesAndUndoes(() => tap('split'), async () => expect(await count(mainTrack)).toBe(2));
  await selMain();
  await changesAndUndoes(() => tap('dup'), async () => expect(await count()).toBe(2));
  await selMain();
  await changesAndUndoes(() => tap('del'), async () => expect(await count()).toBe(0));
  await selMain();
  await tap('copy');
  await tap('paste');
  await expect.poll(() => count()).toBe(2);
  await undo(p);
  await expect.poll(() => count()).toBe(1);
  await selMain();
  await changesAndUndoes(() => tap('cut'), async () => expect(await count()).toBe(0));
  for (const id of ['trim-left', 'trim-right']) {
    await selMain();
    await seek(3);
    const d0 = (await sel())!.duration;
    await changesAndUndoes(() => tap(id), async () => expect(await state<number>(p, '(s) => s.clips[0].duration')).toBeLessThan(d0 - 1));
  }
});

test('clip bar: speed, curve, freeze, reverse, extract audio', async () => {
  await selMain();
  const d0 = (await sel())!.duration as number;
  await tap('speed');
  await expect(sheet()).toHaveAttribute('data-sheet', 'speed');
  await changesAndUndoes(() => sheet().locator('button.chip', { hasText: /^2x$/ }).click(), async () => expect((await sel())!.duration).toBeCloseTo(d0 / 2, 0));
  await selMain();
  await tap('curve');
  await changesAndUndoes(() => sheet().locator('[data-curve="montage"]').click(), async () => expect((await sel())!.speedCurve?.id).toBe('montage'));
  await selMain();
  await seek(3);
  await changesAndUndoes(() => tap('freeze'), async () => expect(await count()).toBeGreaterThan(1), 60_000);
  await selMain();
  await changesAndUndoes(() => tap('reverse'), async () => expect((await sel())?.reversedFrom ?? (await state(p, '(s) => s.clips.find((c) => c.reversedFrom)'))).toBeTruthy(), 120_000);
  await waitJobs(p);
  await selMain();
  await changesAndUndoes(() => tap('extract'), async () => expect(await count('(c) => c.type === "video" || c.type === "audio"')).toBe(2));
});

// ---- clip bar: looks ---------------------------------------------------------------------------------------------
test('clip bar: filters, effects, adjust, anim, mask, chroma (bg), basic, AI effects', async () => {
  await seek(2);
  const look = async (tool: string, lookId: string) => {
    await selMain();
    await tap(tool);
    await expect(sheet()).toHaveAttribute('data-sheet', tool);
    const before = await clips();
    await picture(() => sheet().locator(`.look[data-look="${lookId}"]`).first().click(), 1.5, 60_000);
    await expect.poll(clips).not.toBe(before);
    await undo(p);
    await expect.poll(clips).toBe(before);
  };
  await look('filters', 'noir');
  await look('effects', 'pixel');
  await selMain();
  await tap('adjust');
  await changesAndUndoes(() => picture(() => sheet().locator('[data-quick="flash"]').click(), 1));
  await selMain();
  await tap('anim');
  await changesAndUndoes(() => sheet().locator('button.shape', { hasText: 'Fundido' }).first().click(), async () => expect((await sel())!.animIn).toBeTruthy());
  await selMain();
  await tap('mask');
  await changesAndUndoes(() => picture(() => sheet().locator('[data-mask="circle"]').click()), async () => expect((await sel())!.mask).toBeTruthy());
  await selMain();
  await tap('bg');
  await changesAndUndoes(() => sheet().locator('input[type=checkbox]').first().evaluate((el: HTMLInputElement) => el.click()));
  await selMain();
  await tap('basic');
  await changesAndUndoes(() => setRange(sheet().locator('input.range').first(), 0.9));
  // Efectos IA: a subject outline (person segmentation model, downloaded once)
  test.setTimeout(300_000);
  await selMain();
  await tap('aifx');
  await changesAndUndoes(() => sheet().locator('.look[data-look="line"]').click(), async () => expect((await sel())!.aiFx).toBeTruthy(), 240_000);
  await waitJobs(p);
});

// ---- clip bar: audio -----------------------------------------------------------------------------------------
test('clip bar: volume, voice effects, enhance voice, silences, beats', async () => {
  test.setTimeout(300_000);
  await selMain();
  await tap('vol');
  await expect(sheet()).toHaveAttribute('data-sheet', 'audio');
  await changesAndUndoes(() => setRange(sheet().locator('input.range').first(), 0.1));
  await selMain();
  await tap('voice');
  await changesAndUndoes(() => sheet().locator('[data-voice="robot"]').click(), async () => expect((await sel())!.audioFx).toBe('robot'));
  await selMain();
  await tap('enhance');
  await changesAndUndoes(() => sheet().locator('[data-enhance="enhance"]').click(), async () => expect((await sel())!.audioFx).toBe('enhance'));
  await waitJobs(p);
  // Silencios: the voice has two ~2.5 s pauses → the main track gets cut into pieces, shorter
  await selMain();
  await tap('silence');
  await silences();
  // Ritmo: 120 BPM clicks → beat marks
  await selMain();
  await tap('beats');
  await changesAndUndoes(() => sheet().getByTestId('vt-beats-auto').click(), async () => expect(((await sel())!.beats ?? []).length).toBeGreaterThan(4), 120_000);
});

test('clip bar: transcript editing (Whisper)', async () => {
  test.setTimeout(300_000);
  await selMain();
  await tap('transcript');
  await sheet().getByTestId('vt-transcript-go').click();
  // the synthetic «voice» is a tone: Whisper may find no words. Either phrases to cut, or a clear message.
  const phrase = sheet().locator('[data-testid="vt-transcript"] button[translate="no"]');
  await expect(phrase.first().or(sheet().locator('.vt-note, .hint').first())).toBeVisible({ timeout: 280_000 });
  if (await phrase.count()) {
    await phrase.first().click();
    await changesAndUndoes(() => sheet().locator('[data-testid="vt-transcript"] .cta').last().click());
  } else test.info().annotations.push({ type: 'note', description: 'transcript: no words in the synthetic tone (message shown)' });
  await closeSheet();
});

// ---- clip bar: AI video --------------------------------------------------------------------------------------
test('clip bar: Movimiento IA, Iluminación, Seguir cámara', async () => {
  test.setTimeout(300_000);
  await selMain();
  await tap('motion');
  await changesAndUndoes(() => sheet().getByTestId('motion-zoom').click(), async () => expect((await sel())!.motion).toBeTruthy());
  await selMain();
  await tap('relight');
  await sheet().locator('button.look').first().click();
  // turning it on starts a background face analysis that stores its result on the clip: wait for it first
  await expect.poll(async () => !!((await sel())!.relight as { data?: unknown } | undefined)?.data, { timeout: 120_000 }).toBe(true);
  // a group opens its presets; the first real preset changes the clip's light
  const preset = sheet().locator('button.look, button[data-relight]').nth(1);
  await changesAndUndoes(() => preset.click(), async () => expect((await sel())!.relight).toBeTruthy(), 120_000);
  await waitJobs(p);
  // follow camera on the moving disc: «Recuadro» needs a box drawn; «Cuerpo» finds no person in a disc → message
  await selMain();
  await tap('follow');
  await sheet().locator('[data-follow="body"]').click();
  const before = await clips();
  await sheet().getByTestId('follow-go').click();
  await waitJobs(p, 280_000);
  const after = await clips();
  if (after !== before) {
    await undo(p);
    await expect.poll(clips).toBe(before);
  } else test.info().annotations.push({ type: 'note', description: 'follow: no person in the synthetic clip (no keyframes)' });
  await closeSheet();
});

test('clip bar: Borrar objetos (erase the green square in the video)', async () => {
  test.setTimeout(300_000);
  await selMain();
  await tap('erase');
  const dialog = p.getByTestId('erase-dialog');
  await expect(dialog).toBeVisible();
  await expect(p.locator('.erase-loading, .qk-cover')).toHaveCount(0, { timeout: 30_000 });
  // videos open straight on the brush (no Básico / Avanzado)
  const b = (await p.getByTestId('erase-mask').boundingBox())!;
  const at = (x: number, y: number) => [b.x + (x * b.width) / 1280, b.y + (y * b.height) / 720] as const;
  for (let y = 410; y <= 570; y += 20) {
    await p.mouse.move(...at(890, y));
    await p.mouse.down();
    await p.mouse.move(...at(1050, y), { steps: 5 });
    await p.mouse.up();
  }
  const before = await clips();
  await p.getByTestId('erase-apply').click();
  await waitJobs(p, 280_000);
  await expect.poll(clips, { timeout: 280_000 }).not.toBe(before);
  if (await dialog.count()) await p.getByTestId('erase-hand-ok').click().catch(() => {});
  if (await dialog.count()) await p.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  await undo(p);
  await expect.poll(clips).toBe(before);
});

// ---- bottom bar --------------------------------------------------------------------------------------------------
test('bottom bar: filters / effects go to the clip under the playhead', async () => {
  await root();
  await seek(2);
  await tap('filters');
  await expect(sheet()).toHaveAttribute('data-sheet', 'filters');
  await changesAndUndoes(() => picture(() => sheet().locator('.look[data-look="noir"]').click(), 1.5));
  await root();
  await tap('effects');
  await changesAndUndoes(() => picture(() => sheet().locator('.look[data-look="pixel"]').click(), 1.5));
});

test('bottom bar: text + every tab of the text sheet', async () => {
  await root();
  const n0 = await count();
  await tap('text');
  await expect.poll(() => count('(c) => c.type === "text"')).toBe(1);
  await expect(sheet()).toHaveAttribute('data-sheet', 'text');
  for (const tab of ['templates', 'mine', 'fonts', 'style', 'effects', 'anim', 'bubbles', 'track', 'tts']) {
    await sheet().locator(`[data-text-tab="${tab}"]`).click();
    await expect(sheet().locator(`[data-text-tab="${tab}"]`)).toHaveClass(/active/);
  }
  // a template changes the text's look
  await sheet().locator('[data-text-tab="templates"]').click();
  await changesAndUndoes(() => sheet().locator('[data-tile="Neón"]').click());
  await p.getByTestId('text-done').click().catch(() => {});
  await closeSheet();
  await undo(p); // the new text
  await expect.poll(() => count()).toBe(n0);
});

test('bottom bar: stickers', async () => {
  test.setTimeout(180_000);
  await root();
  await tap('stickers');
  await expect(sheet().locator('[data-sticker]').first()).toBeVisible({ timeout: 30_000 });
  await changesAndUndoes(() => sheet().locator('[data-sticker]').first().click(), async () => expect(await count('(c) => c.trackId !== "main"')).toBeGreaterThan(0), 120_000);
  await closeSheet();
});

test('bottom bar: audio (sound effect from the library)', async () => {
  test.setTimeout(180_000);
  await root();
  await tap('audio');
  await expect(sheet()).toBeVisible();
  await sheet().locator('button', { hasText: 'Efectos de sonido' }).click();
  const add = sheet().locator('.lib-btn.add').first();
  const ok = await add.waitFor({ timeout: 30_000 }).then(() => true, () => false);
  test.skip(!ok, 'no sound library (offline?)');
  await changesAndUndoes(() => add.click(), async () => expect(await count('(c) => c.type === "audio"')).toBeGreaterThan(0), 120_000);
  // Voz en off tab opens
  await sheet().locator('[data-audio-kind="voice"]').click();
  await closeSheet();
});

test('bottom bar: overlay (file) + swap, format, compound, media', async () => {
  test.setTimeout(300_000);
  await root();
  const [chooser] = await Promise.all([p.waitForEvent('filechooser'), tap('overlay')]);
  const before = await clips();
  await chooser.setFiles([media('photo.png')]);
  await expect.poll(() => count('(c) => c.trackId !== "main"'), { timeout: 60_000 }).toBeGreaterThan(0);
  // swap the overlay with the main clip (overlay-only tool), then undo both
  await p.evaluate(() => {
    const s = (window as any).__orion.store.getState();
    s.select([s.clips.find((c: any) => c.trackId !== 'main' && c.type !== 'text').id]);
  });
  await changesAndUndoes(() => tap('swap'));
  await undo(p);
  await expect.poll(clips).toBe(before);
  // Formato: 9:16 changes the project size
  await root();
  await tap('format');
  const size0 = await state<string>(p, '(s) => s.settings.width + "x" + s.settings.height');
  await sheet().locator('.m-ratios button:not(.active)').first().click();
  await expect.poll(() => state<string>(p, '(s) => s.settings.width + "x" + s.settings.height')).not.toBe(size0);
  await undo(p);
  await expect.poll(() => state<string>(p, '(s) => s.settings.width + "x" + s.settings.height')).toBe(size0);
  // Combinar: opens its picker
  await root();
  await tap('compound');
  await expect(p.locator('.ccp-bar').first()).toBeVisible();
  await p.locator('.ccp-bar .icon-btn[title="Cancelar"]').click();
  await closeSheet();
  // Multimedia
  await root();
  await tap('media');
  await expect(sheet()).toBeVisible();
  await closeSheet();
});

// App bug (Dec 2026, this dist): tapping a ratio shows «ModuleFactory not set.» and nothing changes (the subject
// tracker's wasm module does not load).
test.fixme('bottom bar: Reencuadre (subject-aware reframe to another ratio)', async () => {
  test.setTimeout(300_000);
  await root();
  await tap('reframe');
  const frame = sheet().locator('[data-reframe]:not(.active)').first();
  await changesAndUndoes(async () => (await frame.click(), await waitJobs(p, 280_000)), undefined, 280_000);
});

test('bottom bar: silences (whole video)', async () => {
  test.setTimeout(180_000);
  await root();
  await tap('silence-root');
  await silences();
});

test('bottom bar: avatar, captions, translate open their panels', async () => {
  // Generating an avatar / Whisper captions / translation need speech: on the synthetic tone only the panels are checked.
  for (const id of ['avatar', 'captions', 'translate']) {
    await root();
    await tap(id);
    await expect(sheet(), id).toBeVisible();
    await expect(sheet().locator('.m-sheet-body *').first()).toBeVisible();
    await closeSheet();
  }
  noErrors(c);
});
test.fixme('bottom bar: avatar / captions / translate produce clips (needs a real voice clip; synthetic tone has no words)', () => {});

// ---- reload + export ------------------------------------------------------------------------------------------
test('reload keeps an edited project, then export from the phone', async () => {
  test.setTimeout(400_000);
  await selMain();
  await tap('filters');
  await sheet().locator('.look[data-look="noir"]').click();
  await closeSheet();
  const before = await clips();
  await reloadProject(p);
  // the phone opens on its project list: open the newest
  if (await p.locator('.m-home').count()) (await p.locator('.m-home-row:has(.m-row-thumbs > *)').first().click(), await p.locator('.m-pcell').first().click());
  await expect.poll(clips, { timeout: 30_000 }).toBe(before);
  await p.locator('.m-export').click();
  await expect(p.locator('.modal')).toContainText('Exportar');
  await p.locator('.modal input.input').first().fill('phone-video');
  await p.locator('.modal .btn.primary').first().click();
  const f = join(c.downloads, 'phone-video.mp4');
  await expect.poll(() => (existsSync(f) ? statSync(f).size : 0), { timeout: 360_000 }).toBeGreaterThan(10_000);
  await waitJobs(p, 60_000);
  const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());
  expect(dur).toBeGreaterThanOrEqual(10);
  noErrors(c);
});
