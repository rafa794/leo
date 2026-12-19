import { expect, test } from '@playwright/test';
import * as H from './helpers';

/** «Quitar fondo» › Animal u objeto (lib/objectTrack.ts): tap the orange disc, only it stays. Downloads 77 MB. */
let c: H.Ctx;
test.beforeAll(async () => (c = await H.launch()));
test.afterAll(() => H.close(c));

const cut = () => H.state<{ key: string; rev: number; part?: boolean } | undefined>(c.page, '(s) => s.clips[0].cutObject');
/** share of the viewer that isn't the (black) canvas background */
const kept = async () => {
  const p = await H.viewerPixels(c.page);
  let n = 0;
  for (let i = 0; i < p.length; i += 4) if (p[i] + p[i + 1] + p[i + 2] > 60) n++;
  return n / (p.length / 4);
};

test('tap an object: followed in the background, only it stays; part / whole; reload; export', async () => {
  test.setTimeout(400_000);
  const { page } = c;
  await H.desktopVideoProject(page, [H.media('e2e.mp4')]);
  await page.evaluate(() => {
    const s = (window as unknown as { __orion: { store: { getState(): { select(i: string[]): void; setTime(t: number): void; clips: { id: string }[] } } } }).__orion.store.getState();
    s.select([s.clips[0].id]);
    s.setTime(1);
  });
  await page.getByText('Quitar fondo', { exact: true }).first().click();
  await page.locator('.toggle', { hasText: 'Quitar fondo automático' }).click();
  await page.getByRole('button', { name: 'Animal u objeto' }).click();
  await page.waitForTimeout(500);
  // the disc: the most orange pixel block of the viewer
  const at = await page.locator('.stage canvas').first().evaluate((q: HTMLCanvasElement) => {
    const t = document.createElement('canvas');
    t.width = 96;
    t.height = 54;
    const g = t.getContext('2d')!;
    g.drawImage(q, 0, 0, 96, 54);
    const d = g.getImageData(0, 0, 96, 54).data;
    let x = 0, y = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 180 && d[i + 1] > 60 && d[i + 1] < 190 && d[i + 2] < 90) (x += (i / 4) % 96), (y += Math.floor(i / 4 / 96)), n++;
    return [x / n / 96, y / n / 54];
  });
  const b = (await page.locator('.stage canvas').first().boundingBox())!;
  await page.mouse.click(b.x + b.width * at[0], b.y + b.height * at[1]);
  await expect.poll(async () => (await cut())?.rev, { timeout: 300_000 }).toBe(2);
  await page.waitForTimeout(500);
  expect(await kept()).toBeLessThan(0.5);
  expect(await kept()).toBeGreaterThan(0.005);
  const key = (await cut())!.key;
  await page.getByRole('button', { name: 'Solo esa parte' }).click();
  await expect.poll(async () => { const o = await cut(); return o?.part && o.key !== key ? o.rev : 0; }, { timeout: 200_000 }).toBe(2);
  await H.undo(page);
  expect((await cut())!.key).toBe(key);
  await H.exportMp4(c, 'objeto', 1);
  await H.reloadProject(page);
  await expect.poll(async () => (await cut())?.rev, { timeout: 20_000 }).toBe(2);
  await page.waitForTimeout(2500);
  expect(await kept()).toBeLessThan(0.5);
  H.noErrors(c);
});
