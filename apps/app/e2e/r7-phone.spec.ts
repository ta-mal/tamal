import { expect, type Page, test } from './base';
import { tapDish } from './helpers';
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

/** The whole menu again (the search box empty), waited for: the list re-ranks as it settles. */
async function clearSearch(page: Page): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill('');
  await expect.poll(() => page.locator('.pos-order .pos-tile').count()).toBeGreaterThan(3);
}

for (const size of PHONES) {
  const tag = `${String(size.width)}x${String(size.height)}`;
  // Every phone shows two whole rows under the search and the categories (#1260, ERMO 2026-12-20).
  const rowsShown = async (page: Page) => {
    expect(await dishRows(page)).toBeGreaterThanOrEqual(2);
  };

  test.describe(`phone order at ${tag}`, () => {
    test('a dish just tapped is not covered by the notice, nor is the order sheet', async ({
      page,
    }) => {
      const [name] = await makeReal(page, 1);
      expect(name).toBeTruthy();
      const label = await floorAsBeto(page, size);
      await openTable(page, label);
      await clearSearch(page);
      // #1612: the test's own dish, by name, in its own category (the first). The n-th tile was
      // whatever the shared menu put there: the menu opens on "Lo más pedido" only when the sales
      // landed first, other tests' dishes come and go, and a dish that asks for a choice first
      // shows no "added" notice.
      const firstCategory = menu(page).locator('.pos-cats .pos-chip:not([data-tab="top"])').first();
      await firstCategory.press('Enter');
      await expect(firstCategory).toHaveAttribute('aria-pressed', 'true');
      const tile = page.locator('.pos-order .pos-tile', {
        has: page.locator('.pos-item', { hasText: name ?? '' }),
      });
      await tile.evaluate((el) => {
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
      });
      // A key press on the dish itself: a list that moves under a click can't send it elsewhere.
      await tapDish(tile.locator('.pos-item'));
      const toast = page.getByTestId('added-toast').locator('.pos-toast');
      await expect(toast).toBeVisible();
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))),
      );
      // Both measured now: a dish that landed meanwhile may have moved the tile.
      const note = await toast.boundingBox();
      const tapped = await tile.boundingBox();
      await shot(page, 'phone-toast');
      expect(tapped).not.toBeNull();
      expect(note).not.toBeNull();
      if (tapped !== null && note !== null) {
        const apart = note.y + note.height <= tapped.y || note.y >= tapped.y + tapped.height;
        expect(
          apart,
          `toast ${JSON.stringify(note)} over the tapped tile ${JSON.stringify(tapped)}`,
        ).toBe(true);
      }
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
      // #1260: after a split too, every phone keeps two whole rows (the dish tile is a name and
      // one row of buttons, the parts of the split are one row of 44 px).
      expect(await dishRows(page)).toBeGreaterThanOrEqual(2);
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
