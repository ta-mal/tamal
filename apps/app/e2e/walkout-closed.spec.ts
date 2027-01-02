import { expect, type Page, test } from './base';
import { enter, giveOwnTable, openPay, pairByLink, tapDish, typePin } from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2342 (waiter loop r175, proposed, recommended default): a bill a guest left without paying
 * says so in Cuentas cerradas and on the closed bill ("Se fue sin pagar · $N sin cobrar · autorizó
 * Marisol"), and offers no "Pide factura" (nothing was paid); "Pedir lo mismo" stays. A bill paid
 * in full, on the same table, still offers "Pide factura". The table and the dishes are this
 * test's own (the dishes are deleted at the end).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function makeDish(page: Page, name: string, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  return ((await made.json()) as { id: string }).id;
}

async function ringAndSend(page: Page, label: string, dish: string) {
  await table(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await page
    .getByRole('region', { name: 'Pedido', exact: true })
    .getByRole('button', { name: /^Enviar/ })
    .click();
  await expect(page.getByText('Todo enviado')).toBeVisible();
}

test.describe('a walkout on the closed bill (TM-2342)', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('says "Se fue sin pagar" and hides Pide factura; a paid bill keeps it', async ({ page }) => {
    test.setTimeout(180_000);
    const label = await giveOwnTable(page);
    const walked = unique('Gringa');
    const paid = unique('Corona');
    const dishes = [await makeDish(page, walked, 13000), await makeDish(page, paid, 4500)];
    try {
      await pairByLink(page);
      await enter(page, 'Marisol', '1111');

      // the guest leaves: $130.00 sent, the manager's PIN closes the bill
      await navigation(page).getByRole('button', { name: 'Mesas' }).click();
      await ringAndSend(page, label, walked);
      await page.getByTestId('walkout-open').click();
      const sheet = page.getByRole('dialog', { name: `Se fue sin pagar · Mesa ${label}` });
      const marisol = sheet.getByRole('radio', { name: 'Marisol' });
      if ((await marisol.count()) > 0) await marisol.click();
      await expect(sheet.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
      await typePin(page, '1111');
      await expect(sheet).toHaveCount(0);

      // the same table, a second guest who pays in full
      await ringAndSend(page, label, paid);
      await openPay(page, page.getByRole('button', { name: 'Cobrar $45.00' }));
      const pay = page.getByRole('dialog', { name: 'Cobrar' });
      await pay.getByRole('button', { name: 'Exacto', exact: true }).click();
      const done = page.getByRole('dialog', { name: 'Cobrado' });
      await done.getByRole('button', { name: 'Listo', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });

      // Cuentas cerradas: the walkout's row says it, the paid row does not
      const rows = page.getByTestId('closed-checks').locator('.pos-card', {
        hasText: `Mesa ${label}`,
      });
      const walkRow = rows.filter({ has: page.getByTestId('closed-check-walkout') });
      await expect(walkRow).toHaveCount(1, { timeout: 30_000 });
      await expect(walkRow.getByTestId('closed-check-walkout')).toHaveText(
        'Se fue sin pagar · $130.00 sin cobrar · autorizó Marisol',
      );
      await expect(rows).toHaveCount(2);

      // the closed bill of the walkout
      await walkRow.click();
      const account = page.getByTestId('closed-account');
      await expect(account.getByTestId('closed-walkout')).toHaveText(
        'Se fue sin pagar · $130.00 sin cobrar · autorizó Marisol',
      );
      await expect(account.getByTestId('factura-ask')).toHaveCount(0);
      await expect(account.getByTestId('order-same-button')).toBeVisible();
      await expect(account.getByRole('button', { name: 'Reabrir cuenta' })).toBeVisible();

      // the paid bill of the same table keeps Pide factura
      await navigation(page).getByRole('button', { name: 'Mesas' }).click();
      const paidRow = page
        .getByTestId('closed-checks')
        .locator('.pos-card', { hasText: `Mesa ${label}` })
        .filter({ hasNot: page.getByTestId('closed-check-walkout') });
      await expect(paidRow).toHaveCount(1);
      await paidRow.click();
      const paidAccount = page.getByTestId('closed-account');
      await expect(paidAccount.getByTestId('factura-ask')).toBeVisible();
      await expect(paidAccount.getByTestId('closed-walkout')).toHaveCount(0);
    } finally {
      for (const id of dishes) {
        await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
      }
    }
  });
});
