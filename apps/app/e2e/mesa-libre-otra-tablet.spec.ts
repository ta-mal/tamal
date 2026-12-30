import { randomUUID } from 'node:crypto';
import { type BrowserContext, expect, type Page, test } from './base';
import { orderOpened } from './helpers';
import { add, billsOnServer, makeDish, tablet, tile, unique } from './two-tablets';

/**
 * TM-2147 (waiter loop r128): Marisol opens a free table on her tablet and its order screen is
 * empty; Ana opens the same table on hers, rings two beers and a gringa and sends them. Marisol's
 * screen picks up Ana's order on its own (within the sync interval), says who opened the table
 * and when, and a dish Marisol rings after goes onto that same order: the table keeps one bill.
 * Own table, tablets and dishes in the shared mock.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const opened: BrowserContext[] = [];
/** Dishes made for the test, deleted after it so the shared menu stays small. */
const dishIds: string[] = [];
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

test.describe('a free table another tablet orders at (TM-2147)', () => {
  test.setTimeout(150_000);
  test.afterEach(async ({ request }) => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
    for (const id of dishIds.splice(0)) {
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });

  test('the empty order screen adopts the order Ana sent, and Marisol’s dish goes onto it', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `L${Math.random().toString(36).slice(2, 7)}` };
    const [corona, gringa] = [unique('Corona'), unique('Gringa')];
    dishIds.push(await makeDish(page, corona, 4500));
    dishIds.push(await makeDish(page, gringa, 8500));
    const ana = await tablet(browser, baseURL, own, opened);
    const marisol = await tablet(browser, baseURL, own, opened, { name: 'Marisol', pin: '1111' });
    for (const each of [ana, marisol]) await each.setViewportSize({ width: 1024, height: 768 });

    // Marisol opens the free table first: an empty order.
    await tile(marisol, own.label).click();
    await orderOpened(marisol);
    await expect(ticket(marisol).getByText('El pedido está vacío')).toBeVisible();

    // Ana opens it too, rings 2 Corona and 1 Gringa, and sends them.
    await tile(ana, own.label).click();
    await orderOpened(ana);
    await add(ana, corona);
    await expect(ana.getByTestId('order-total')).toHaveText('$45.00');
    await add(ana, corona);
    await expect(ana.getByTestId('order-total')).toHaveText('$90.00');
    await add(ana, gringa);
    await expect(ana.getByTestId('order-total')).toHaveText('$175.00');
    // The button's second line names where it goes ("Enviar (2) · Barra y Cocina").
    await ticket(ana)
      .getByRole('button', { name: /^Enviar \(\d+\)/ })
      .click();
    await expect
      .poll(() => billsOnServer(page, own.id), { timeout: 30_000 })
      .toMatchObject({ open: 1, total: 17500 });

    // Marisol touched nothing: her screen picks up Ana's round and says who opened the table.
    await expect(marisol.getByTestId('join-notice')).toHaveText(
      /^Ana ya abrió esta mesa a las? \d\d:\d\d$/,
      { timeout: 30_000 },
    );
    await expect(marisol.getByTestId('order-total')).toHaveText('$175.00');
    await expect(ticket(marisol).locator('.pos-tline.is-sent')).not.toHaveCount(0);

    // Her own beer stays unsent with Ana's round, then goes onto the same order.
    await add(marisol, corona);
    await expect(marisol.getByTestId('order-total')).toHaveText('$220.00');
    await ticket(marisol).getByRole('button', { name: 'Enviar (1)' }).click();
    await expect
      .poll(() => billsOnServer(page, own.id), { timeout: 30_000 })
      .toEqual({ open: 1, dishes: [corona, corona, corona, gringa].sort(), total: 22000 });
  });
});
