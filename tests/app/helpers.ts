import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Shared pieces of the end-to-end suites (tests/app/*.spec.ts). Each suite launches the real app (built `dist/`,
 * or ORION_APP = a packaged binary) in a throwaway profile, with ORION_E2E=1 so `window.__orion` (store, player…)
 * is there to check results. Done criteria per tool: docs/agents/e2e.md.
 */
export const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
export const MEDIA = join(ROOT, 'tests/app/media');
/** synthetic media (scripts/make-e2e-media.mjs): built on first use */
export function media(name: 'e2e.mp4' | 'e2e2.mp4' | 'beats.wav' | 'voice.wav' | 'photo.png') {
  const f = join(MEDIA, name);
  if (!existsSync(f)) execFileSync('node', [join(ROOT, 'scripts/make-e2e-media.mjs')], { stdio: 'inherit' });
  return f;
}
/** the maintainer's local test clips (public/_test, not in git): real faces for Retrato / Maquillaje */
export const localClip = (name: string) => {
  for (const base of [join(ROOT, 'public/_test'), join(ROOT, '../../../public/_test')]) if (existsSync(join(base, name))) return join(base, name);
  return undefined;
};

export type Ctx = { app: ElectronApplication; page: Page; profile: string; downloads: string; errors: string[] };

export async function launch(size: 'desktop' | 'phone' = 'desktop'): Promise<Ctx> {
  const profile = mkdtempSync(join(tmpdir(), 'orion-test-profile-'));
  const downloads = mkdtempSync(join(tmpdir(), 'orion-test-out-'));
  const packaged = process.env.ORION_APP;
  const env = { ...process.env, ORION_E2E: '1' } as Record<string, string>;
  const app = await electron.launch(
    packaged
      ? { executablePath: resolve(ROOT, packaged), args: [`--user-data-dir=${profile}`], env }
      : { args: [ROOT, `--user-data-dir=${profile}`], cwd: ROOT, env },
  );
  await app.evaluate(({ session }, dir) => {
    session.defaultSession.on('will-download', (_e, item) => item.setSavePath(`${dir}/${item.getFilename()}`));
  }, downloads);
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // the app's own notes ("Leo: …", e.g. GPU or CPU for AI) go to the test output
  page.on('console', (m) => m.text().startsWith('Leo:') && console.log(m.text().slice(0, 200)));
  await page.setViewportSize(size === 'phone' ? { width: 412, height: 900 } : { width: 1440, height: 900 });
  return { app, page, profile, downloads, errors };
}

export async function close(c?: Ctx) {
  if (!c) return;
  await c.app.close().catch(() => {});
  rmSync(c.profile, { recursive: true, force: true });
  rmSync(c.downloads, { recursive: true, force: true });
}

/** first launch: skip the welcome, pick Spanish. Leaves the start screen showing. */
export async function firstRun(page: Page) {
  await page.waitForSelector('.wl-skip, .lang-screen, [data-testid=home], .m-home, .topbar', { timeout: 30_000 });
  if (await page.locator('.wl-skip').count()) await page.locator('.wl-skip').click();
  if (await page.locator('.lang-screen').count()) await page.locator('.lang-opt', { hasText: 'Español' }).click();
}

/** desktop: a new video project with these files on the timeline (main track, in order) */
export async function desktopVideoProject(page: Page, files: string[]) {
  await firstRun(page);
  await page.locator('.home-card[data-start="video"]').click();
  await page.locator('.panel-body input[type=file]').first().setInputFiles(files);
  await expect(page.locator('[data-media-id]')).toHaveCount(files.length, { timeout: 60_000 });
  for (let i = 0; i < files.length; i++) await page.locator('[data-media-id]').nth(i).dblclick();
  await expect(page.locator('.tl-clip')).toHaveCount(files.length);
}

/** phone: home → new video project with these files */
export async function phoneVideoProject(page: Page, files: string[]) {
  await firstRun(page);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.m-new[data-start="video"]').click()]);
  await chooser.setFiles(files);
  await expect(page.locator('.mt-clip')).toHaveCount(files.length, { timeout: 60_000 });
}

// ---- reading results -------------------------------------------------------------------------------------------

/** the editor state (zustand) — needs ORION_E2E */
export const state = <T>(page: Page, f: string) =>
  page.evaluate((src) => {
    const s = (window as unknown as { __orion: { store: { getState(): unknown } } }).__orion.store.getState();
    return new Function('s', `return (${src})(s)`)(s);
  }, f) as Promise<T>;
export const clipsState = (page: Page) => state<Array<Record<string, unknown>>>(page, '(s) => s.clips');
export const selected = (page: Page) => state<Record<string, unknown> | undefined>(page, '(s) => s.clips.find((c) => c.id === s.selectedIds[0])');
export const undo = (page: Page) => page.evaluate(() => (window as unknown as { __orion: { store: { getState(): { undo(): void } } } }).__orion.store.getState().undo());
export const waitOrion = (page: Page) => page.waitForFunction(() => !!(window as unknown as { __orion?: unknown }).__orion, null, { timeout: 15_000 });

/** a tiny copy of the viewer's pixels (desktop `.stage canvas`, phone the same canvas) */
export const viewerPixels = (page: Page) =>
  page.locator('.stage canvas').first().evaluate((c: HTMLCanvasElement) => {
    const t = document.createElement('canvas');
    t.width = 64;
    t.height = 36;
    const g = t.getContext('2d')!;
    g.drawImage(c, 0, 0, 64, 36);
    return [...g.getImageData(0, 0, 64, 36).data];
  });
export const pixelDiff = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;

/** «changes the picture»: runs `act`, then waits until the viewer differs from before by more than `min` */
export async function expectPictureChange(page: Page, act: () => Promise<unknown>, min = 2, timeout = 20_000) {
  const before = await viewerPixels(page);
  await act();
  await expect.poll(async () => pixelDiff(await viewerPixels(page), before), { timeout }).toBeGreaterThan(min);
}

/** the background-job card (lib/busy.ts) is gone = the long job finished */
export async function waitJobs(page: Page, timeout = 240_000) {
  await expect(page.locator('.busy-cover, .export-jobs .ej-row:not(.done)')).toHaveCount(0, { timeout });
}

/** exports the project and checks a real MP4 came out (size + ffprobe duration) */
export async function exportMp4(c: Ctx, name: string, minSeconds = 1) {
  const { page, downloads } = c;
  await page.locator('.topbar .btn.primary').click();
  await expect(page.locator('.modal')).toContainText('Exportar vídeo');
  await page.locator('.modal input.input').first().fill(name);
  await page.locator('.modal .btn.primary').click();
  await expect(page.locator('.export-jobs .ej-row.done').last()).toBeVisible({ timeout: 300_000 });
  const f = join(downloads, `${name}.mp4`);
  await expect.poll(() => (existsSync(f) ? statSync(f).size : 0), { timeout: 30_000 }).toBeGreaterThan(10_000);
  const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());
  expect(dur).toBeGreaterThanOrEqual(minSeconds);
  return f;
}

/** reload the app window and wait for the autosaved project to come back */
export async function reloadProject(page: Page) {
  await page.waitForTimeout(1500); // autosave debounce
  await page.reload();
  await waitOrion(page);
  // a reload opens on the start screen: back into the autosaved project
  const resume = page.getByText('Seguir editando').first();
  if (await resume.isVisible({ timeout: 5000 }).catch(() => false)) await resume.click();
}

export const noErrors = (c: Ctx) => expect(c.errors.filter((e) => !/ResizeObserver/.test(e))).toEqual([]);
export type { Locator };
