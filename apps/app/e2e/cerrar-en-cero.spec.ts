import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * #1854 (proposed, recommended default "cerrar-en-cero", waiter loop r58): the staff meal. Four
 * Gringas de pastor on a table of this test's own, sent; "Descuento a la cuenta" 100 %, reason
 * "Comida de personal": the bill is $0.00 and "Cerrar cuenta · $0.00" sits where Cobrar was. One
 * tap closes it with no payment: back on Mesas a toast says why, the table is free, and the bill
 * is in "Cuentas cerradas" with its discount. Against the mock API with a dish of its own (taken
 * off the menu when the test ends); the sale stays on the tablet (`keepSalesOnTablet`).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const dishIds: string[] = [];
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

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

test.describe('Cerrar cuenta · $0.00 (#1854)', () => {
  test.afterEach(async ({ request }) => {
    for (const id of dishIds.splice(0)) {
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });

  test('a staff meal at 100 % closes with one tap and lands in Cuentas cerradas', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const dish = `Gringa de pastor ${Math.random().toString(36).slice(2, 7)}`;
    await makeDish(page, dish, 8500);
    const tableLabel = await giveOwnTable(page);
    // a printer that answers, so Enviar goes back to Mesas with its toast (design 5.3)
    await page.addInitScript(() => {
      (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
        print: () => Promise.resolve({ ok: true }),
      };
    });
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Marisol', '1111');
    const table = page.locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${tableLabel}$`) }),
    });
    await table.click();
    await expect(page.getByRole('heading', { name: `Mesa ${tableLabel}` })).toBeVisible();
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    for (let n = 1; n <= 4; n += 1) {
      await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
      await expect(page.getByTestId('order-total')).toHaveText(`$${String(85 * n)}.00`);
    }
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Volver a la mesa' }).click();
    await expect(page.getByTestId('order-total')).toHaveText('$340.00');
    await expect(ticket(page).getByTestId('close-at-zero')).toHaveCount(0);

    await ticket(page).getByRole('button', { name: 'Descuento a la cuenta' }).click();
    const sheet = page.getByRole('dialog', { name: 'Descuento a la cuenta' });
    await sheet.getByPlaceholder('Ej. 12.5').fill('100');
    await sheet.getByRole('radio', { name: 'Comida de personal' }).click();
    await expect(sheet).toContainText('quedaría en $0.00');
    await sheet.getByRole('button', { name: 'Aplicar descuento' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId('order-total')).toHaveText('$0.00');

    // Cobrar gives way to one button: the bill closes with no payment step
    await expect(ticket(page).getByRole('button', { name: /^Cobrar/ })).toHaveCount(0);
    const close = ticket(page).getByRole('button', { name: 'Cerrar cuenta · $0.00' });
    await expect(close).toBeVisible();
    await close.click();

    await expect(page.getByTestId('sent-toast')).toContainText(
      `Mesa ${tableLabel}: cuenta cerrada sin cobro. Quedó como Comida de personal.`,
    );
    await expect(page.getByRole('dialog', { name: 'Cobrar' })).toHaveCount(0);
    // the table is free again on Mesas
    await expect(table).not.toContainText('$0.00');

    const closed = page
      .getByTestId('closed-checks')
      .locator('.pos-card', { hasText: `Mesa ${tableLabel}` });
    await expect(closed).toContainText('$0.00');
    await closed.click();
    const account = page.getByTestId('closed-account');
    await expect(account).toBeVisible();
    await expect(account.getByTestId('closed-total')).toHaveText('$0.00');
    await expect(account.getByTestId('closed-free')).toHaveText(
      'Cerrada sin cobro · Comida de personal',
    );
    await expect(account.getByTestId('closed-lines').locator('li')).toHaveCount(1);
  });
});
