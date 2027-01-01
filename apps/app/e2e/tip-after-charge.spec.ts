import { expect, type Page, test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  lockTablet,
  openPay,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #2043 (proposed, recommended default, waiter loop r106): the guest remembers the tip after the
 * card was charged. Mesa X, 2 Gringa de pastor + 1 Cerveza, $215.00, charged by card with no
 * tip; on the closed bill: Agregar propina, 10 %, Cobrar propina $21.50 = 3 taps, no reopen and
 * no PIN. The bill stays closed and lists "Propina · Tarjeta $21.50"; the corte of the drawer
 * counts $21.50 more in tips and the same $215.00 of sales. Beto (cashier, 2222) opens the
 * test's own drawer on its own tablet and sells on its own table; Marisol (manager, 1111) closes
 * it. Its dishes are deleted at the end; its sales stay on the tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const cajaTab = (page: Page) => navigation(page).getByRole('button', { name: 'Caja' });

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

test.describe('Agregar propina on a closed bill (#2043)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('a card bill with no tip gets 10 % in 3 taps; the corte counts the tip, not a sale', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const label = await giveOwnTable(page);
    const gringa = unique('Gringa de pastor');
    const beer = unique('Cerveza Corona');
    const ids = [await makeDish(page, gringa, 8500), await makeDish(page, beer, 4500)];
    try {
      // a printer that answers, so Enviar and the receipt end with nothing to tell
      await page.addInitScript(() => {
        (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
          print: () => Promise.resolve({ ok: true }),
        };
      });
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await cajaTab(page).click();
      await page.getByLabel('Fondo de caja').fill('1000');
      await page.getByRole('button', { name: 'Abrir turno' }).click();
      await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
      await navigation(page).getByRole('button', { name: 'Mesas' }).click();

      const table = page.locator('.pos-table', {
        has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${label}$`) }),
      });
      await table.click();
      await orderOpened(page);
      const search = menu(page).getByRole('searchbox', { name: 'Buscar en el menú' });
      await search.fill(gringa);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(gringa) }));
      await expect(page.getByTestId('order-total')).toHaveText('$85.00');
      await tapDish(menu(page).getByRole('button', { name: new RegExp(gringa) }));
      await expect(page.getByTestId('order-total')).toHaveText('$170.00');
      await search.fill(beer);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(beer) }));
      await expect(page.getByTestId('order-total')).toHaveText('$215.00');
      await page.getByRole('button', { name: /^Enviar \(/ }).click();
      await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
      await page.getByRole('button', { name: 'Volver a la mesa' }).click();
      await expect(page.getByTestId('order-total')).toHaveText('$215.00');

      // Cobrar > Tarjeta > Cobrar $215.00, no tip
      await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
      const pay = page.getByRole('dialog', { name: 'Cobrar' });
      await pay.getByRole('radio', { name: 'Tarjeta' }).check();
      await pay.getByRole('button', { name: 'Cobrar $215.00' }).click();
      const done = page.getByRole('dialog', { name: 'Cobrado' });
      await expect(done.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
      await expect(done.getByTestId('closed-notice')).not.toContainText('Imprimiendo');
      // the Cobrado sheet offers it too; this test takes it from the closed bill
      await expect(done.getByTestId('add-tip-paid')).toBeVisible();
      await done.getByRole('button', { name: 'Listo' }).click();
      await expect(done).toHaveCount(0);

      const closed = page
        .getByTestId('closed-checks')
        .locator('.pos-card', { hasText: `Mesa ${label}` });
      await expect(closed).toContainText('$215.00');
      await closed.click();
      const account = page.getByTestId('closed-account');
      await expect(account.getByTestId('closed-total')).toHaveText('$215.00');
      await expect(account.getByTestId('payment-line')).toHaveText(['Tarjeta $215.00']);

      // 3 taps: Agregar propina, 10 %, Cobrar propina (the card already picked)
      let taps = 0;
      const addTip = account.getByTestId('add-tip-button');
      await expect(addTip).toBeEnabled();
      await addTip.click();
      taps += 1;
      const sheet = page.getByRole('dialog', { name: 'Agregar propina' });
      await expect(sheet.getByTestId('tip-after-charged')).toHaveText(
        'Tarjeta $215.00 · sin propina',
      );
      await expect(sheet.getByRole('radio', { name: 'Tarjeta' })).toBeChecked();
      await sheet.getByRole('button', { name: /^10%/ }).click();
      taps += 1;
      const charge = sheet.getByTestId('tip-after-charge');
      await expect(charge).toHaveText('Cobrar propina $21.50');
      await charge.click();
      taps += 1;
      expect(taps).toBe(3);
      await expect(sheet).toHaveCount(0);

      await expect(account.getByTestId('payment-line')).toHaveText([
        'Tarjeta $215.00',
        'Propina · Tarjeta $21.50',
      ]);
      await expect(account.getByTestId('reprint-note')).toHaveText('Propina cobrada: $21.50');
      await expect(account.getByTestId('closed-total')).toHaveText('$215.00');
      await lockTablet(page);

      // Marisol closes the drawer: $1,000.00, the float; the tip went on the card.
      await enter(page, 'Marisol', '1111');
      await cajaTab(page).click();
      await page.getByRole('button', { name: 'Cerrar turno' }).click();
      const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
      await expect(counting).toBeVisible();
      await counting.getByLabel('Cuántos $500.00').fill('2');
      await expect(counting.getByTestId('counted-total')).toContainText('$1,000.00');
      await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
      await expect(page.getByTestId('result-difference')).toHaveText('Cuadra');

      // this drawer is the test's own: its tips are the one tip, its sales the one bill
      const paper = page.getByTestId('cash-ticket');
      await expect(paper).toContainText(/Venta neta \(con IVA\)\s+\$215\.00/);
      await expect(paper).toContainText(/Propinas\s+\$21\.50/);
      await expect(paper).toContainText(/Cuentas cerradas\s+1/);
    } finally {
      for (const id of ids) await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });
});
