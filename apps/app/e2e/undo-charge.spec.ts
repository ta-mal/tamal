import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * "Deshacer cobro" (#1287), against the mock API: after a whole cash payment closes the check its
 * taker sees the button for 10 seconds, no PIN; one tap reopens the table owing the whole check.
 * The mock is shared and never reset: every dish has its own name and every test its own table.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

/** A tablet on Mesas, signed in as Beto, with a $210.00 sent check on a table of its own. */
async function floorWithCheck(page: Page): Promise<{ label: string; dish: string }> {
  const label = await giveOwnTable(page);
  const dish = unique('Costilla');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name: dish, category_id: first.id, price: 21000 },
  });
  expect(made.ok()).toBe(true);
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
  await expect(page.getByTestId('order-total')).toHaveText('$210.00');
  await page
    .getByRole('region', { name: 'Pedido', exact: true })
    .getByRole('button', { name: /^Enviar/ })
    .click();
  await expect(table(page, label)).toContainText('$210.00');
  return { label, dish };
}

test.describe('Deshacer cobro (#1287)', () => {
  test('after Exacto closed the table, one tap on the toast reopens it owing the whole check', async ({
    page,
  }) => {
    const { label } = await floorWithCheck(page);
    await table(page, label).click();
    await page.getByRole('button', { name: 'Cobrar $210.00' }).click();
    await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
    // Exacto leaves for Mesas on its own; the toast is there with the table free.
    await expect(table(page, label)).toContainText('Libre', { timeout: 10_000 });
    const toast = page.getByTestId('undo-toast');
    await expect(toast).toContainText('cobro cerrado');
    await toast.getByRole('button', { name: 'Deshacer cobro' }).click();
    await expect(toast).toContainText('cobro deshecho');
    await expect(table(page, label)).toContainText('$210.00');
    await expect(table(page, label)).not.toContainText('Libre');
  });

  test('after the undo the table can be split again, 3 taps from the table (#1301)', async ({
    page,
  }) => {
    const { label } = await floorWithCheck(page);
    await table(page, label).click();
    await page.getByRole('button', { name: 'Cobrar $210.00' }).click();
    await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
    await expect(table(page, label)).toContainText('Libre', { timeout: 10_000 });
    await page.getByTestId('undo-toast').getByRole('button', { name: 'Deshacer cobro' }).click();
    await expect(table(page, label)).toContainText('$210.00');
    await table(page, label).click();
    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    const split = page.getByRole('dialog', { name: 'Dividir cuenta' });
    await expect(split).not.toContainText('Ya hay un cobro');
    await split.getByRole('button', { name: '3 partes' }).click();
    await expect(page.getByRole('region', { name: 'Cuentas' }).getByRole('listitem')).toHaveCount(
      3,
    );
    await expect(page.getByRole('region', { name: 'Cuentas' })).toContainText('$70.00');
  });

  test('with change the Cobrado sheet carries the button, and it closes the sheet', async ({
    page,
  }) => {
    const { label } = await floorWithCheck(page);
    await table(page, label).click();
    await page.getByRole('button', { name: 'Cobrar $210.00' }).click();
    await pay(page).getByRole('button', { name: '$300.00', exact: true }).click();
    await expect(page.getByTestId('change-due')).toHaveText('Da de cambio $90.00');
    // One button: the toast stays out of the sheet's way.
    await expect(page.getByTestId('undo-charge')).toHaveCount(0);
    await page.getByTestId('undo-charge-sheet').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // Back on Mesas, with the table open again and owing the whole check.
    await expect(table(page, label)).toContainText('$210.00');
    await expect(table(page, label)).not.toContainText('Libre');
  });

  test('after the 10 seconds the button is gone and the table stays closed', async ({ page }) => {
    const { label } = await floorWithCheck(page);
    await table(page, label).click();
    await page.getByRole('button', { name: 'Cobrar $210.00' }).click();
    await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
    await expect(table(page, label)).toContainText('Libre', { timeout: 10_000 });
    await expect(page.getByTestId('undo-charge')).toBeVisible();
    await expect(page.getByTestId('undo-charge')).toHaveCount(0, { timeout: 12_000 });
    await expect(table(page, label)).toContainText('Libre');
  });
});
