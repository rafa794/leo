import { expect, test } from '@playwright/test';
import { close, desktopVideoProject, launch, media, noErrors, state, type Ctx } from './helpers';

// «Descargar desde URL» needs the internet (yt-dlp + the site). Run with LEO_NET=1; skipped otherwise.
// Big Buck Bunny (Blender Foundation, CC BY 3.0) on YouTube: separate video-only and audio-only streams.
const URL = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';

test.describe('desktop · descargar desde URL', () => {
  test.skip(!process.env.LEO_NET, 'needs the internet (LEO_NET=1)');
  let c: Ctx;
  test.beforeAll(async () => {
    c = await launch('desktop');
    await desktopVideoProject(c.page, [media('e2e.mp4')]);
  });
  test.afterAll(() => close(c));

  test('lists qualities, downloads 360p (video + audio joined) and the audio alone into Multimedia', async () => {
    test.setTimeout(300_000);
    const { page } = c;
    await page.getByTestId('url-download-open').click();
    const dlg = page.getByTestId('url-download');
    await dlg.locator('input[type=url]').fill(URL);
    await dlg.getByRole('button', { name: 'Buscar' }).click();
    const opts = dlg.locator('.url-dl-opt');
    await expect(opts.first()).toBeVisible({ timeout: 120_000 });
    const labels = await opts.locator('b').allInnerTexts();
    console.log('Leo: calidades', labels.join(' | '));
    expect(labels).toContain('Solo audio');
    expect(labels.some((l) => l.startsWith('1080p'))).toBe(true);

    const before = await state<number>(page, '(s) => s.media.length');
    await opts.filter({ hasText: /^360p/ }).first().click();
    await dlg.getByRole('button', { name: /Descargar y añadir/ }).click();
    await page.waitForFunction((n) => (window as any).__orion.store.getState().media.length > n, before, { timeout: 240_000 });
    const v = await state<{ kind: string; height: number; hasAudio: boolean; duration: number; name: string }>(page, '(s) => s.media[s.media.length - 1]');
    console.log('Leo: vídeo', JSON.stringify(v));
    expect(v.kind).toBe('video');
    expect(v.height).toBe(360);
    expect(v.hasAudio).toBe(true);
    expect(v.duration).toBeGreaterThan(500);

    await page.getByTestId('url-download-open').click();
    await dlg.locator('input[type=url]').fill(URL);
    await dlg.getByRole('button', { name: 'Buscar' }).click();
    await opts.filter({ hasText: 'Solo audio' }).click();
    await dlg.getByRole('button', { name: /Descargar y añadir/ }).click();
    await page.waitForFunction((n) => (window as any).__orion.store.getState().media.length > n + 1, before, { timeout: 240_000 });
    const a = await state<{ kind: string; name: string }>(page, '(s) => s.media[s.media.length - 1]');
    console.log('Leo: audio', JSON.stringify(a));
    expect(a.kind).toBe('audio');
    expect(a.name).toMatch(/\.m4a$/);
    noErrors(c);
  });

  // one public link per site (taken from yt-dlp's own extractor tests; sites remove posts, so update them if one dies)
  for (const [site, link] of [
    ['TikTok', 'https://www.tiktok.com/@patroxofficial/video/6742501081818877190?langCountry=en'],
    ['Instagram', 'https://www.instagram.com/reel/Chunk8-jurw/'],
    ['X', 'https://twitter.com/captainamerica/status/719944021058060289'],
    ['Vimeo', 'https://vimeo.com/groups/travelhd/videos/22439234'],
  ])
    test(`${site}: the default quality arrives with sound`, async () => {
      test.setTimeout(240_000);
      const { page } = c;
      const dlg = page.getByTestId('url-download');
      await page.getByTestId('url-download-open').click();
      await dlg.locator('input[type=url]').fill(link);
      await dlg.getByRole('button', { name: 'Buscar' }).click();
      const opts = dlg.locator('.url-dl-opt');
      await expect(opts.first()).toBeVisible({ timeout: 120_000 });
      console.log(`Leo: ${site}`, (await opts.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')).join(' | '));
      const before = await state<number>(page, '(s) => s.media.length');
      await dlg.getByRole('button', { name: /Descargar y añadir/ }).click();
      await page.waitForFunction((n) => (window as any).__orion.store.getState().media.length > n, before, { timeout: 200_000 });
      const v = await state<{ kind: string; height: number; hasAudio: boolean; duration: number }>(page, '(s) => s.media[s.media.length - 1]');
      console.log(`Leo: ${site} →`, JSON.stringify({ kind: v.kind, height: v.height, hasAudio: v.hasAudio, duration: v.duration }));
      expect(v.kind).toBe('video');
      if (site !== 'Instagram') expect(v.hasAudio).toBe(true); // that reel has no sound track
      expect(v.duration).toBeGreaterThan(1);
    });
});
