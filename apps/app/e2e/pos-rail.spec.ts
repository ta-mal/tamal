import { expect, test } from './base';
import { orderOpened } from './helpers';
import { expectNoSideScroll, floorAsAna, openOwnTable, shot } from './r6-helpers';
import { navigation, signInDemo } from './shell-helpers';

/**
 * D26 (design 3, 7 and question 8): on a paired POS device the rail is icons 76 px wide with the
 * names under them, so the menu gets 4 tile columns at 1280 x 800. A manager's laptop keeps
 * DESIGN.md's 232 px rail.
 */

const SIZES = [
  { name: 'phone-360x640', width: 360, height: 640 },
  { name: 'phone-390x667', width: 390, height: 667 },
  { name: 'phone-390x844', width: 390, height: 844 },
  { name: 'tablet-1024x768', width: 1024, height: 768 },
  { name: 'tablet-1280x800', width: 1280, height: 800 },
] as const;

for (const size of SIZES) {
  test(`the POS rail at ${size.name}`, async ({ page }) => {
    await page.setViewportSize(size);
    const label = await floorAsAna(page);
    const nav = navigation(page);
    await expect(nav).toBeVisible();
    await expectNoSideScroll(page);
    await shot(page, `rail-floor-${size.name}`);
    if (size.width < 600) {
      // A phone keeps its bar at the bottom.
      const bar = await nav.boundingBox();
      expect((bar?.y ?? 0) + (bar?.height ?? 0)).toBeGreaterThan(size.height - 4);
      return;
    }
    const box = await nav.boundingBox();
    expect(Math.round(box?.width ?? 0), 'rail width').toBe(76);
    // Names stay under the icons, and each target is a thumb's size.
    for (const button of await nav.getByRole('button').all()) {
      const b = await button.boundingBox();
      expect(b?.width ?? 0).toBeGreaterThanOrEqual(48);
      expect(b?.height ?? 0).toBeGreaterThanOrEqual(48);
      const icon = await button.locator('.nav-icon').boundingBox();
      const text = await button.locator('.nav-label').boundingBox();
      expect(text?.y ?? 0, 'label under its icon').toBeGreaterThan(icon?.y ?? 0);
      expect(text?.x ?? 0).toBeGreaterThanOrEqual((b?.x ?? 0) - 1);
      expect((text?.x ?? 0) + (text?.width ?? 0)).toBeLessThanOrEqual(
        (b?.x ?? 0) + (b?.width ?? 0) + 1,
      );
    }
    await openOwnTable(page, label);
    await orderOpened(page);
    // TM-2036: the menu opens on "Lo más pedido" once the shared mock has sales, and that tab
    // holds only what other tests sold (one tile, one column). A real category is always full.
    await page.locator('.pos-cats .pos-chip:not([data-tab="top"])').first().click();
    await expect.poll(() => page.locator('.pos-order .pos-item').count()).toBeGreaterThan(3);
    await expectNoSideScroll(page);
    await shot(page, `rail-order-${size.name}`);
    const columns = await page.evaluate(() => {
      const xs = [...document.querySelectorAll('.pos-order .pos-items .pos-item')].map((e) =>
        Math.round(e.getBoundingClientRect().left),
      );
      return new Set(xs).size;
    });
    if (size.width >= 1280) expect(columns, 'tile columns').toBeGreaterThanOrEqual(4);
    else expect(columns, 'tile columns').toBeGreaterThanOrEqual(3);
  });
}

test('a manager on a laptop keeps the 232 px rail', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInDemo(page, 'dueño');
  const box = await navigation(page).boundingBox();
  expect(Math.round(box?.width ?? 0)).toBeGreaterThanOrEqual(220);
});
