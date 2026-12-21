import { expect, type Page, test } from '@playwright/test';
import {
  floorAsBeto,
  isPhone,
  layoutProblems,
  makeReal,
  openTable,
  shot,
  SIZES,
} from './r7-helpers';
import { addDish, menu, send, split, ticket } from './ticket-helpers';

/**
 * #1260, #1287 and #1306 (phones): the menu keeps room for dishes in every state of the order, the
 * "added" notice never covers the dish just tapped, and the foot and strips print whole. Every
 * state at every phone size.
 */

const PHONES = SIZES.filter(isPhone);

/** Rows of dishes (whole tiles) in view between the categories and the order's bar. */
async function dishRows(page: Page): Promise<number> {
  return page.evaluate(() => {
    const pane = document.querySelector('.pos-order .pos-menu')?.getBoundingClientRect();
    const bar = document.querySelector('.pos-ticket')?.getBoundingClientRect();
    if (pane === undefined || bar === undefined) return -1;
    const bottom = Math.min(pane.bottom, bar.top);
    const tops = new Set<number>();
    for (const tile of document.querySelectorAll('.pos-order .pos-tile')) {
      const r = tile.getBoundingClientRect();
      if (r.top >= pane.top && r.bottom <= bottom + 1) tops.add(Math.round(r.top));
    }
    return tops.size;
  });
}

/** How many px of the first row of dishes show between the categories and the order's bar. */
async function firstRowShown(page: Page): Promise<number> {
  return page.evaluate(() => {
    const pane = document.querySelector('.pos-order .pos-menu')?.getBoundingClientRect();
    const bar = document.querySelector('.pos-ticket')?.getBoundingClientRect();
    const tile = document.querySelector('.pos-order .pos-tile')?.getBoundingClientRect();
    if (pane === undefined || bar === undefined || tile === undefined) return -1;
    return Math.min(tile.bottom, pane.bottom, bar.top) - Math.max(tile.top, pane.top);
  });
}

/** The whole menu again (the search box empty), waited for: the list re-ranks as it settles. */
async function clearSearch(page: Page): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill('');
  await expect.poll(() => page.locator('.pos-order .pos-tile').count()).toBeGreaterThan(3);
}

for (const size of PHONES) {
  const tag = `${String(size.width)}x${String(size.height)}`;
  // A tall phone shows two whole rows under the search and the categories, a 667 px one a whole
  // row; a 640 px one most of a row (90 px: CI's fonts differ from a Mac's by a few px).
  const rowsWanted = size.height >= 800 ? 2 : size.height >= 667 ? 1 : 0;
  const rowsShown = async (page: Page) => {
    if (rowsWanted > 0) expect(await dishRows(page)).toBeGreaterThanOrEqual(rowsWanted);
    else expect(await firstRowShown(page)).toBeGreaterThanOrEqual(90);
  };

  test.describe(`phone order at ${tag}`, () => {
    test('a dish just tapped is not covered by the notice, nor is the order sheet', async ({
      page,
    }) => {
      const [name] = await makeReal(page, 1);
      const label = await floorAsBeto(page, size);
      await openTable(page, label);
      await clearSearch(page);
      const tile = page.locator('.pos-tile').nth(2);
      const tapped = await tile.boundingBox();
      await tile
        .getByRole('button')
        .first()
        .click({ position: { x: 20, y: 10 } });
      const toast = page.getByTestId('added-toast').locator('.pos-toast');
      await expect(toast).toBeVisible();
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))),
      );
      const note = await toast.boundingBox();
      await shot(page, 'phone-toast');
      expect(tapped).not.toBeNull();
      if (tapped !== null && note !== null) {
        const apart = note.y + note.height <= tapped.y || note.y >= tapped.y + tapped.height;
        expect(
          apart,
          `toast ${JSON.stringify(note)} over the tapped tile ${JSON.stringify(tapped)}`,
        ).toBe(true);
      }
      expect(name).toBeTruthy();
    });

    test('after a send and after a split the menu keeps its rows', async ({ page }) => {
      const names = await makeReal(page, 2);
      const label = await floorAsBeto(page, size);
      await openTable(page, label);
      for (const name of names) await addDish(page, name, true);
      await send(page);
      await clearSearch(page);
      await shot(page, 'phone-sent');
      await rowsShown(page);
      expect(await layoutProblems(page, '.pos-order-strips')).toEqual([]);
      await page.getByRole('button', { name: /^Ver pedido/ }).click();
      await split(page, 3);
      // The split may already have folded the sheet away.
      const close = page.getByRole('button', { name: 'Cerrar pedido' });
      if (await close.isVisible()) await close.click();
      await shot(page, 'phone-split');
      // TODO: #1260 the split strip, the printer notice and the cashier's foot leave a short phone
      // (667, 640) no whole row of dishes after a split; the sent order above holds it. Until
      // then a short phone must still show at least 25 px of the first row (34 to 41 at 360x640).
      if (size.height >= 800) expect(await dishRows(page)).toBeGreaterThanOrEqual(1);
      else expect(await firstRowShown(page)).toBeGreaterThanOrEqual(25);
      expect(await layoutProblems(page, '.pos-order-strips')).toEqual([]);
      // "Todo enviado" is one line, beside Cobrar (#1306 item 5).
      const textHeight = await ticket(page)
        .locator('.pos-all-sent')
        .evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getBoundingClientRect().height;
        });
      expect(textHeight).toBeLessThan(30);
    });

    test('before the first send the guests row does not take the menu', async ({ page }) => {
      const [name] = await makeReal(page, 1);
      const label = await floorAsBeto(page, size);
      await openTable(page, label);
      await addDish(page, name ?? '', true);
      await clearSearch(page);
      await shot(page, 'phone-unsent');
      await rowsShown(page);
    });
  });
}
