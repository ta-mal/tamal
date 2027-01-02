import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink, tapDish } from './helpers';

/**
 * TM-1895 (waiter loop r66 nits), against the mock API: an order sent with no internet never
 * says "Todo enviado"; after a part payment "Cobrar el resto" is the main button and "Listo" the
 * secondary one; a transfer's key of one character asks again. The tablet keeps its sales
 * (`keepSalesOnTablet`) and sells on a table of its own (`giveOwnTable`), so the shared mock
 * never sees this test's order.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page, name: string, price: number): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
}

const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

test.describe('waiter loop r66 nits (TM-1895)', () => {
  test('offline an order never says "Todo enviado"; Cobrar el resto is the main button; a one-character key asks again', async ({
    page,
  }) => {
    const dish = unique('Cecina');
    const label = await giveOwnTable(page);
    await makeDish(page, dish, 30000);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await table(page, label).click();
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    await expect(page.getByTestId('order-total')).toHaveText('$300.00');

    // Sent with internet: all is well, the order says so.
    await page.getByRole('button', { name: 'Enviar (1)' }).click();
    await expect(page.getByText('Todo enviado')).toBeVisible();

    // The network goes: only this tablet holds the order, and it says so.
    await page.context().setOffline(true);
    try {
      await expect(page.getByRole('button', { name: 'Sin internet · se guarda aquí' })).toBeVisible(
        { timeout: 45_000 },
      );
      await expect(page.getByTestId('all-sent-pending')).toHaveText(
        'Se enviará al volver el internet',
      );
      await expect(page.getByText('Todo enviado')).toHaveCount(0);
    } finally {
      await page.context().setOffline(false);
    }

    // A part payment: the rest is the next thing to do.
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByLabel('Monto a cobrar').fill('200');
    await pay.getByLabel('Recibido').fill('200');
    await pay.getByRole('button', { name: 'Cobrar $200.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $100.00');
    await expect(page.getByRole('button', { name: 'Cobrar el resto' })).toHaveClass(/btn-primary/);
    await expect(page.getByRole('button', { name: 'Listo' })).not.toHaveClass(/btn-primary/);

    // A transfer key of one character asks again, in words; four characters go through.
    await page.getByRole('button', { name: 'Cobrar el resto' }).click();
    await pay.getByRole('radio', { name: 'Transferencia' }).check();
    await pay.getByLabel('Clave de rastreo de la transferencia').fill('A');
    await pay.getByRole('button', { name: /^Cobrar/ }).click({ force: true });
    await expect(pay.getByRole('alert')).toContainText('de 4 a 30 letras y números');
    await pay.getByLabel('Clave de rastreo de la transferencia').fill('AB12');
    await pay.getByRole('button', { name: 'Cobrar $100.00' }).click();
    await expect(page.getByTestId('pay-left')).toHaveText('La cuenta está pagada.');
  });
});
