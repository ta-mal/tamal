import { expect, type Page, test } from './base';
import { enter, giveOwnTable, pairByLink } from './helpers';
import { tile } from './two-tablets';

/**
 * #2319 (follow-up of #1923): the question of the "¿Sentar aquí de todos modos?" sheet of a table
 * out of service was hidden on a phone and squeezed into a 50 px column on a tablet, because
 * SeatAsk shared a class with the seat strip's "Asiento" label. The question must read in full.
 *
 * The table is this test's own (`giveOwnTable`): no other test sees it or its mark.
 */

const SIZES = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'tablet', width: 1024, height: 768 },
] as const;

const wrap = (page: Page, label: string) =>
  page.locator('.pos-table-wrap', { has: tile(page, label) });
const sheet = (page: Page, label: string) => page.getByRole('dialog', { name: `Mesa ${label}` });

test('the question of an out-of-service table is on screen and wide on a phone and a tablet', async ({
  page,
}) => {
  const label = await giveOwnTable(page);
  let marked = false;
  try {
    await pairByLink(page);
    await enter(page, 'Marisol', '1111');
    const mine = tile(page, label);
    await expect(mine).toBeVisible();

    // Marisol (manager) takes it out of service: the "⋯", Fuera de servicio.
    await wrap(page, label).getByTestId('table-more').click();
    await sheet(page, label).locator('[data-action="service"]').click();
    marked = true;
    await expect(mine).toContainText('Fuera de servicio');

    for (const size of SIZES) {
      await page.setViewportSize({ width: size.width, height: size.height });
      await expect(mine).toBeVisible();
      await mine.click();
      const ask = page.getByTestId('seat-ask');
      await expect(ask, `${size.name}: the question shows`).toBeVisible();
      await expect(ask).toHaveText(
        `Mesa ${label} está fuera de servicio. ¿Sentar aquí de todos modos?`,
      );
      const box = await ask.boundingBox();
      expect(box?.width ?? 0, `${size.name}: the question is at least 200 px wide`).toBeGreaterThan(
        200,
      );
      await page.getByTestId('seat-cancel').click();
      await expect(ask).toHaveCount(0);
    }
  } finally {
    // Take the mark off, whatever happened.
    if (marked && !page.isClosed()) {
      await page.setViewportSize({ width: 1024, height: 768 });
      await wrap(page, label).getByTestId('table-more').click();
      await sheet(page, label).locator('[data-action="service"]').click();
      await expect(tile(page, label)).not.toContainText('Fuera de servicio');
    }
  }
});
