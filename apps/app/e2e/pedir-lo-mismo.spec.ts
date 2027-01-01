import { expect, type Page, test } from './base';
import {
  closedCheck,
  enter,
  floorDrawn,
  handOutPaid,
  keepSalesOnTablet,
  openPay,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * TM-1844 "Pedir lo mismo" (waiter loop r56): a regular's last order is found in "Cuentas
 * cerradas" (searched by total), and from the closed bill two taps (the button, a table) copy
 * every dish into a new unsent order at today's prices. Against the mock API with a tablet and
 * dishes of its own; the sale stays on the tablet (`keepSalesOnTablet`).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
/** The dishes a test made, taken off the shared menu when it ends. */
const dishIds: string[] = [];
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

async function makeDish(page: Page, name: string, price: number): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  dishIds.push(((await made.json()) as { id: string }).id);
}

test.describe('Pedir lo mismo (TM-1844)', () => {
  test.afterEach(async ({ request }) => {
    for (const id of dishIds.splice(0)) {
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });

  test('a closed bill is found by its total and ordered again on a table in 2 taps', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const dishes = [unique('Gringa de pastor'), unique('Cerveza Corona')];
    await makeDish(page, dishes[0] ?? '', 8500);
    await makeDish(page, dishes[1] ?? '', 4500);
    await page.addInitScript(() => {
      (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
        print: () => Promise.resolve({ ok: true }),
      };
    });
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
    for (const name of dishes) {
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
    }
    await expect(page.getByTestId('order-total')).toHaveText('$130.00');
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Volver a la mesa' }).click();
    await expect(page.locator('.pos-order-head .pos-folio')).toHaveText(/\S/);
    const folio = ((await page.locator('.pos-order-head .pos-folio').textContent()) ?? '').trim();
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByRole('radio', { name: 'Efectivo' }).check();
    await pay.getByLabel('Recibido').fill('200');
    await pay.getByRole('button', { name: 'Cobrar $130.00' }).click();
    await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
    await page.getByRole('button', { name: 'Listo' }).click();
    // #1817: paid before the kitchen is done, the bag waits on "Para llevar" until Entregar.
    await floorDrawn(page);
    await handOutPaid(page, folio);

    // The list is searched by total: a total nobody has finds nothing, this one finds the bill.
    const search = page.getByTestId('closed-search');
    await expect(page.getByTestId('closed-checks')).toBeVisible();
    await search.fill('999999');
    await expect(page.getByText('Ninguna cuenta coincide con la búsqueda.')).toBeVisible();
    await search.fill('130');
    await expect(closedCheck(page, folio)).toBeVisible();
    await closedCheck(page, folio).click();
    await expect(page.getByTestId('closed-total')).toHaveText('$130.00');

    // Tap 1: "Pedir lo mismo". Tap 2: a free table.
    await page.getByTestId('order-same-button').click();
    const sheet = page.getByTestId('same-sheet');
    await expect(sheet).toBeVisible();
    const table = sheet.locator('button[data-table-id]').last();
    const label = (await table.textContent()) ?? '';
    await table.click();

    // A new, unsent order on that table with both dishes at today's prices.
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId('closed-account')).toHaveCount(0);
    await expect(page.getByTestId('order-total')).toHaveText('$130.00');
    await expect(page.getByRole('button', { name: /^Enviar \(2\)/ })).toBeVisible();
    await expect(page.getByText(`Mesa ${label}`).first()).toBeVisible();
  });
});
