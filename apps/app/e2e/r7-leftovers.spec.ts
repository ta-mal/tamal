import { expect, test } from '@playwright/test';
import { enter, keepSalesOnTablet, pairByLink } from './helpers';
import {
  clearSearch,
  floorAsBeto,
  isPhone,
  layoutProblems,
  makeReal,
  openTable,
  seatsOnThisTablet,
  shot,
  SIZES,
  twoRows,
} from './r7-helpers';
import { addDish, send, split } from './ticket-helpers';

/**
 * #1306 and #1260 (round 7 leftovers): at every size (tablet 1280 x 800, 1024 x 768, portrait
 * 800 x 1280, phones 390 x 844, 390 x 667, 360 x 640) the menu keeps two whole rows of dishes in
 * every state of an order, and a takeout has no seats and shows its whole name.
 */

for (const size of SIZES) {
  test.describe(`round 7 leftovers at ${size.name}`, () => {
    test('two whole rows of dishes before a send, after it and after a split (#1260)', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const names = await makeReal(page, 2);
      await seatsOnThisTablet(page, false);
      const label = await floorAsBeto(page, size);
      await openTable(page, label);
      await addDish(page, names[0] ?? '', true);
      await clearSearch(page);
      await shot(page, 'unsent');
      await twoRows(page, 'unsent');
      await addDish(page, names[1] ?? '', true);
      await send(page);
      await clearSearch(page);
      await shot(page, 'sent');
      await twoRows(page, 'sent');
      if (isPhone(size)) await page.getByRole('button', { name: /^Ver pedido/ }).click();
      await split(page, 3);
      const close = page.getByRole('button', { name: 'Cerrar pedido' });
      if (await close.isVisible()) await close.click();
      await clearSearch(page);
      await shot(page, 'split');
      await twoRows(page, 'split');
      expect(await layoutProblems(page, '.pos-order-strips')).toEqual([]);
    });

    test('a takeout has no seats and shows its whole name (#1306)', async ({ page }) => {
      test.setTimeout(120_000);
      const dishes = await makeReal(page, 2);
      await page.setViewportSize(size);
      await keepSalesOnTablet(page);
      await seatsOnThisTablet(page, true);
      await pairByLink(page);
      await enter(page, 'Ana', '3333');
      await page
        .getByRole('group', { name: 'Pedido sin mesa' })
        .getByRole('button', { name: 'Para llevar' })
        .click();
      const who = `Guadalupe Hernandez Villalobos ${Math.random().toString(36).slice(2, 5)}`;
      await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
      const box = page.getByRole('textbox', { name: 'Nombre' });
      await expect(box).toBeFocused();
      await box.fill(who);
      await expect(box).toHaveValue(who);
      await box.press('Enter');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const title = page.getByRole('heading', { name: new RegExp(who) });
      await expect(title).toBeVisible();
      await shot(page, 'takeout-empty');
      // The whole name shows: no ellipsis and no line cut off.
      const cut = () =>
        title.evaluate((h) =>
          Math.max(h.scrollWidth - h.clientWidth, h.scrollHeight - h.clientHeight),
        );
      expect(await cut(), 'the name is not cut').toBeLessThanOrEqual(1);
      await clearSearch(page);
      await twoRows(page, 'takeout, empty');
      let total = 0;
      for (const dish of dishes) {
        await addDish(page, dish, false);
        // The next tap and the send wait for the line to land: a send before that takes one line.
        total += 45;
        await expect(page.getByTestId('order-total')).toHaveText(`$${total.toFixed(2)}`);
      }
      // "N en el pedido" takes a band off the foot of the menu for 5 s by design (#1306): measure
      // the rows once that passing notice is gone, not while it shows (#1438).
      // It shows once the save lands, maybe after the total: see it first, or the wait is vacuous.
      const added = page.getByTestId('added-toast').locator('.pos-toast');
      await expect(added).toBeVisible();
      await expect(added).toHaveCount(0);
      await clearSearch(page);
      await shot(page, 'takeout-dish');
      // Seats are the chairs of a table: a takeout has none, though the location uses them.
      await expect(page.getByText('Asiento', { exact: true })).toHaveCount(0);
      await twoRows(page, 'takeout, dishes');
      await send(page);
      await clearSearch(page);
      await twoRows(page, 'takeout, sent');
      expect(await cut(), 'the name is not cut after the send').toBeLessThanOrEqual(1);
      expect(await layoutProblems(page, '.pos-order-head')).toEqual([]);
    });
  });
}
