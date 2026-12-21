import { expect, test } from '@playwright/test';
import { floorAsAna, openOwnTable, shot, SIZES } from './r6-helpers';

/**
 * #1284: the category tabs are never cut with no sign that there are more. Either every tab is
 * whole in the window (a tablet wraps them), or a "Ver más categorías" arrow shows and, tapped,
 * brings the next tabs into view.
 */

for (const size of SIZES) {
  test(`${size.name}: tabs whole, or an arrow that shows the rest`, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    const label = await floorAsAna(page);
    await openOwnTable(page, label);
    const row = page.locator('.pos-cats');
    await expect(row).toBeVisible();
    await shot(page, `1284-${size.name}-cats`);

    const cut = await row.evaluate((el) => {
      const edge = el.getBoundingClientRect();
      return [...el.querySelectorAll('button')].filter((chip) => {
        const r = chip.getBoundingClientRect();
        return r.right > edge.right + 1 || r.left < edge.left - 1;
      }).length;
    });
    const arrow = page.getByTestId('cats-next');
    if (cut === 0) {
      await expect(arrow).toHaveCount(0);
      return;
    }
    await expect(arrow).toBeVisible();
    await expect(arrow).toHaveAccessibleName('Ver más categorías');
    const before = await row.evaluate((el) => el.scrollLeft);
    await arrow.click();
    await expect.poll(() => row.evaluate((el) => el.scrollLeft)).toBeGreaterThan(before);
  });
}
