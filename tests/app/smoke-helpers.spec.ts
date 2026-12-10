import { expect, test } from '@playwright/test';
import { close, desktopVideoProject, launch, media, selected, waitOrion, type Ctx } from './helpers';
let c: Ctx;
test.afterAll(() => close(c));
test('helpers: launch, project with synthetic media, store access', async () => {
  c = await launch('desktop');
  await desktopVideoProject(c.page, [media('e2e.mp4')]);
  await waitOrion(c.page);
  await c.page.locator('.tl-clip').first().click({ position: { x: 30, y: 30 } });
  expect((await selected(c.page))?.type).toBe('video');
});
