import { expect, keepOpenTablesAsk, type Page, test } from './base';
import { enter, giveOwnTable, leaveOrder, openPay, pairByLink, tapDish } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1822 (proposed, recommended default "mesas-abiertas", waiter loop r50): a table paid in part
 * and still open when the drawer closes. "Cerrar turno" asks once "Hay n mesas abiertas. ¿Cerrar
 * el turno de todos modos?" naming the table; the corte then lists it at the top ("Mesas
 * abiertas: n · $X pendientes", what it owes and what is already charged of it) and calls its
 * cobro "Cobros a cuenta de mesas abiertas", never "de otros cortes". The mock is shared and
 * never reset: the table, the dish and the drawer are this test's own (other tests' tables may
 * be open too, so the count is read, not assumed), and the dish is deleted at the end.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function dishOfOwn(page: Page, price: number): Promise<{ id: string; name: string }> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = `Pozole ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  return { id: ((await made.json()) as { id: string }).id, name };
}

test.describe('the corte names the tables still open (#1822)', () => {
  test('a table paid in half is asked about at the close and listed on the corte', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await keepOpenTablesAsk(page); // this test answers the question itself
    const label = await giveOwnTable(page);
    const dish = await dishOfOwn(page, 3500);
    try {
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await page.getByLabel('Fondo de caja').fill('100');
      await page.getByRole('button', { name: 'Abrir turno' }).click();
      await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();

      // $35.00 in 2 parts, one paid in exact cash: $17.50 charged, $17.50 still owed
      await navigation(page).getByRole('button', { name: 'Mesas' }).click();
      await table(page, label).click();
      const menu = page.getByRole('region', { name: 'Menú', exact: true });
      await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish.name);
      await tapDish(menu.getByRole('button', { name: new RegExp(dish.name) }));
      await expect(page.getByTestId('order-total')).toHaveText('$35.00');
      await page.getByRole('button', { name: 'Dividir cuenta' }).click();
      await page
        .getByRole('dialog', { name: 'Dividir cuenta' })
        .getByRole('button', { name: 'Entre 2' })
        .click();
      await openPay(page, page.locator('.pos-pay-button'));
      await page
        .getByRole('dialog', { name: 'Cobrar' })
        .getByRole('button', { name: /Exacto/ })
        .click();
      await expect(page.getByRole('dialog', { name: 'Cobrado' })).toContainText(
        'Falta cobrar $17.50',
      );
      await page.getByRole('button', { name: 'Listo' }).click();
      await expect(page.getByTestId('order-due')).toHaveText('$17.50');
      await leaveOrder(page);

      // the close asks once, naming the table, and blocks nothing
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await page.getByRole('button', { name: 'Cerrar turno' }).click();
      // TM-1974: the same warning counts the bills paid in part (this table is one)
      const ask = page.getByRole('dialog', { name: /mesas? abiertas?.*¿Cerrar el turno/ });
      await expect(ask).toBeVisible();
      await expect(ask.getByRole('heading')).toHaveText(
        /^Hay \d+ mesas? abiertas?( · \d+ platillos? sin enviar)? · \d+ cuentas? con pago parcial\. ¿Cerrar el turno de todos modos\?$/,
      );
      await expect(ask.getByTestId('open-tables-list')).toContainText(`Mesa ${label}`);
      await ask.getByRole('button', { name: 'Cerrar de todos modos' }).click();
      const count = page.getByRole('dialog', { name: 'Contar el cajón' });
      await count.getByLabel('Cuántos $100.00').fill('1');
      await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();

      // the corte: the open tables first, the half paid one with what it owes; its cobro is on
      // an open table, never from another corte
      await expect(page.getByTestId('result-expected')).toHaveText('$117.50');
      const ticket = page.getByTestId('cash-ticket');
      await expect(ticket).toContainText(/Mesas abiertas: \d+ · \$[\d,]+\.\d\d\s+pendientes/);
      await expect(ticket).toContainText(new RegExp(`Mesa ${label}\\s+\\$17\\.50`));
      await expect(ticket).toContainText('Cobrado $17.50 de $35.00');
      // 58 mm: the label wraps after its amount
      await expect(ticket).toContainText(/Cobros a cuenta de mesas\s+\$17\.50\s+abiertas/);
      await expect(ticket).not.toContainText('otros cortes');
      await expect(ticket).toContainText(/Total cobrado neto\s+\$17\.50/);
      const text = (await ticket.textContent()) ?? '';
      expect(text.indexOf('Mesas abiertas')).toBeLessThan(text.indexOf('VENTAS'));
    } finally {
      await page.request.delete(`/v1/menu/items/${dish.id}`, { headers: OWNER });
    }
  });
});
