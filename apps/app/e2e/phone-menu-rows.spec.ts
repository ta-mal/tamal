import { expect, type Page, test } from '@playwright/test';
import { openOrder } from './helpers';
import { seat, send, shot, split, ticket } from './ticket-helpers';

/**
 * #1260: on a phone the menu keeps at least two rows of dishes in view while the order has its
 * notices: the printer banner and the parts of a split fold into one low row and the sheet that
 * opens from the bar, instead of piling up over the menu (design 08 section 7: the menu on top,
 * one bar at the bottom). Every test sells on a table of its own with dishes of its own.
 */

/**
 * `rows`: whole rows of dishes with the printer notice; `splitRows`: the same with the parts of
 * a split above the menu. A short phone (640 to 667 px) has room for one row at most, so there
 * the bottom block's share of the screen is what is held (it was 45 %).
 */
const PHONES = [
  { width: 390, height: 844, rows: 2, splitRows: 1, share: 0.3 },
  { width: 390, height: 667, rows: 0, splitRows: 0, share: 0.36 },
  { width: 360, height: 640, rows: 0, splitRows: 0, share: 0.36 },
];

/** The bottom block (notice, bar, buttons) as a share of the window's height. */
async function blockShare(page: Page): Promise<number> {
  return page.evaluate(() => {
    const r = document.querySelector('.pos-ticket')?.getBoundingClientRect();
    return r === undefined ? 1 : r.height / window.innerHeight;
  });
}

/** How many rows of dishes lie whole in the menu's window (the search is cleared first). */
async function menuRows(page: Page): Promise<number> {
  await page.getByRole('searchbox', { name: 'Buscar en el menú' }).fill('');
  // "Lo más pedido" holds only what this mock sold so far: a category with a full menu.
  await page.locator('.pos-cats .pos-chip:not([data-tab="top"])').first().click();
  await expect.poll(() => page.locator('.pos-tile').count()).toBeGreaterThan(5);
  return page.evaluate(() => {
    const box = document.querySelector('.pos-menu')?.getBoundingClientRect();
    const bar = document.querySelector('.pos-ticket')?.getBoundingClientRect();
    if (box === undefined || bar === undefined) return 0;
    const bottom = Math.min(box.bottom, bar.top);
    const tops = new Set<number>();
    for (const tile of document.querySelectorAll('.pos-tile')) {
      const r = tile.getBoundingClientRect();
      if (r.top >= box.top && r.bottom <= bottom + 1 && r.width > 0) tops.add(Math.round(r.top));
    }
    return tops.size;
  });
}

for (const phone of PHONES) {
  const size = { width: phone.width, height: phone.height };
  const tag = `${String(phone.width)}x${String(phone.height)}`;

  test.describe(`the phone menu at ${tag} (#1260)`, () => {
    test(`one dish sent with no printer: at least ${String(phone.rows)} whole row(s) of dishes, banner showing`, async ({
      page,
    }) => {
      await seat(page, size, 2, { real: true });
      await ticket(page)
        .getByRole('button', { name: /^Enviar/ })
        .click();
      await expect(ticket(page).getByRole('alert')).toBeVisible();
      const rows = await menuRows(page);
      await shot(page, 'phone-sent');
      expect(rows, 'rows with the banner').toBeGreaterThanOrEqual(phone.rows);
      expect(await blockShare(page), 'the bottom block').toBeLessThanOrEqual(phone.share);
      // The banner is in view: it is not scrolled away or hidden to win the room.
      await expect(ticket(page).getByRole('alert')).toBeInViewport({ ratio: 1 });
    });

    test('a split in 3: the parts keep the menu its rows, and the strip is not cut', async ({
      page,
    }) => {
      // Sent first, as at a real table: the guests' row is only asked until the first send.
      await seat(page, size, 2, { real: true, price: 9250 * 3 });
      await send(page);
      await openOrder(page);
      await split(page, 3);
      await shot(page, 'phone-split');
      expect(await menuRows(page), 'rows with the strip').toBeGreaterThanOrEqual(phone.splitRows);
      expect(await blockShare(page), 'the bottom block').toBeLessThanOrEqual(phone.share);
      // Every part whole in its strip, or the strip says it scrolls (a fade at its edge).
      const strip = page.locator('.pos-order-strips .pos-checks ul');
      const info = await strip.evaluate((ul) => {
        const box = ul.getBoundingClientRect();
        const cut = [...ul.querySelectorAll('li')].filter((li) => {
          const r = li.getBoundingClientRect();
          return r.right > box.right + 1 || r.left < box.left - 1;
        }).length;
        return { cut, masked: getComputedStyle(ul).maskImage !== 'none' };
      });
      expect(info.cut === 0 || info.masked, 'a cut part needs the fade').toBe(true);
    });
  });
}
