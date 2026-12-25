import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  openOrder,
  openPay,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * TM-1532: the "Cobrado" sheet after a part cash payment has three buttons (Cobrar el resto,
 * Deshacer cobro, Listo). On a 390 px phone they sat on one no-wrap row and pushed the sheet
 * sideways, so the title read "ado" and a button "ar el resto". Every width: the title, the
 * change, what is left and every button sit fully inside the window, and nothing scrolls
 * sideways. `TAMAL_SHOTS=<folder>` takes pictures (`TAMAL_SHOT_TAG`: before, after).
 * The mock is shared and never reset: own dish, own table.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const OUT = process.env.TAMAL_SHOTS;
const TAG = process.env.TAMAL_SHOT_TAG ?? 'after';
const SIZES = [
  { width: 320, height: 640 },
  { width: 360, height: 640 },
  { width: 390, height: 844 },
  { width: 1024, height: 768 },
];

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

/** The element's box lies inside the window, side to side. */
async function inside(page: Page, what: Locator, name: string): Promise<void> {
  const box = await what.boundingBox();
  const width = page.viewportSize()?.width ?? 0;
  expect(box, `${name} is drawn`).not.toBeNull();
  expect(box?.x ?? -1, `${name} starts inside the window`).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0), `${name} ends inside the window`).toBeLessThanOrEqual(
    width + 0.5,
  );
}

for (const size of SIZES) {
  test(`the Cobrado sheet fits ${String(size.width)} px after a part cash payment`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const label = await giveOwnTable(page);
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
    if (first === undefined) throw new Error('The demo menu has no categories.');
    const dish = `Agua ${Math.random().toString(36).slice(2, 7)}`;
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name: dish, category_id: first.id, price: 21000 },
    });
    expect(made.ok()).toBe(true);
    const itemId = ((await made.json()) as { id: string }).id;
    try {
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await table(page, label).click();
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
      if (size.width < 800) await openOrder(page);
      await page.getByRole('button', { name: 'Dividir cuenta' }).click();
      await page
        .getByRole('dialog', { name: 'Dividir cuenta' })
        .getByRole('button', { name: '3 partes' })
        .click();
      await openPay(page, page.locator('.pos-pay-button'));
      const form = page.getByRole('dialog', { name: 'Cobrar' });
      // A bill above the part: the sheet that follows shows change.
      await form.locator('.pos-quick-cash .pos-chip').nth(1).click();
      const sheet = page.getByRole('dialog', { name: 'Cobrado' });
      await expect(sheet.getByTestId('change-due')).toContainText('Da de cambio');
      await expect(sheet.getByTestId('pay-left')).toContainText('Falta cobrar');
      await expect(sheet.getByTestId('undo-charge-sheet')).toBeVisible();
      const out = OUT;
      if (out !== undefined) {
        await page.screenshot({ path: `${out}/${TAG}-${String(size.width)}.png` });
      }
      await inside(page, sheet, 'the sheet');
      await inside(page, sheet.getByRole('heading', { name: 'Cobrado' }), 'the title');
      await inside(page, sheet.getByTestId('change-due'), 'the change');
      await inside(page, sheet.getByTestId('pay-left'), 'what is left');
      for (const name of ['Cobrar el resto', 'Deshacer cobro', 'Listo']) {
        await inside(page, sheet.getByRole('button', { name, exact: true }), name);
      }
      // The sheet itself is not wider than what it shows (the floor behind it is not this test's).
      const wide = await sheet.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(wide, 'the sheet does not scroll sideways').toBeLessThanOrEqual(1);
      // The buttons clip nothing: no label is wider than its button.
      const clipped = await sheet
        .locator('.pos-sheet-foot .btn')
        .evaluateAll((all) =>
          all.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent),
        );
      expect(clipped).toEqual([]);
    } finally {
      // The mock is shared: the dish this test added goes with it.
      await page.request.delete(`/v1/menu/items/${itemId}`, { headers: OWNER });
    }
  });
}
