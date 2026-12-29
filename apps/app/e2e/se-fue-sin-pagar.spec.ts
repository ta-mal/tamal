import { expect, type Page, test } from './base';
import { enter, giveOwnTable, openPay, pairByLink, tapDish, typePin } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1994 (proposed, recommended default "fuga-gerente", design 08 section 5.6): "Se fue sin
 * pagar". On a table of its own, $130.00 sent ($85.00 + $45.00) and $50.00 paid in cash, the
 * guest leaves. "Se fue sin pagar" and the manager's PIN (Marisol, 1111; asked even though she is
 * the one at the tablet) close the bill: the toast says what was recorded, the corte of this
 * test's own shift shows "SE FUERON SIN PAGAR: 1 · $80.00" with the row, and the sales hold only
 * the $50.00 paid. Ventas de hoy (the server's) counts one more walkout of $80.00 apart from its
 * total. The mock is shared and never reset: the table, the shift and the dishes are this test's
 * own (the dishes are deleted at the end), and the day's figures are read before and after.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const PESOS = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const money = (centavos: number) => PESOS.format(centavos / 100);
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

interface Total {
  net_sales: number;
  walkouts_count?: number | null;
  walkouts_amount?: number | null;
}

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

/** Opens "Ventas de hoy" and gives the server's total as the screen got it, once drawn. */
async function todayTotal(page: Page): Promise<Total> {
  await navigation(page).getByRole('button', { name: 'Mesas' }).click();
  const answer = page.waitForResponse(
    (r) => r.url().includes('/v1/reports/sales') && r.url().includes('group_by=hour'),
  );
  await navigation(page).getByRole('button', { name: 'Ventas de hoy' }).click();
  const response = await answer;
  expect(response.status()).toBe(200);
  const { total } = (await response.json()) as { total: Total };
  await expect(page.getByTestId('today-updated')).toBeVisible();
  await expect(page.getByTestId('today-total')).toHaveText(money(total.net_sales));
  return total;
}

test.describe('a guest left without paying (#1994)', () => {
  test('a manager’s PIN closes the bill; the corte and Ventas de hoy list it apart from sales', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const label = await giveOwnTable(page);
    const gringa = unique('Gringa');
    const corona = unique('Corona');
    const dishes = [await makeDish(page, gringa, 8500), await makeDish(page, corona, 4500)];
    try {
      await pairByLink(page);
      await enter(page, 'Marisol', '1111');
      const before = await todayTotal(page);

      // her own drawer: $100.00 to start
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await page.getByLabel('Fondo de caja').fill('100');
      await page.getByRole('button', { name: 'Abrir turno' }).click();
      await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();

      // $130.00 sent, $50.00 paid in cash
      await navigation(page).getByRole('button', { name: 'Mesas' }).click();
      await table(page, label).click();
      for (const name of [gringa, corona]) {
        await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
        await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
      }
      await expect(page.getByTestId('order-total')).toHaveText('$130.00');
      await page
        .getByRole('region', { name: 'Pedido', exact: true })
        .getByRole('button', { name: /^Enviar/ })
        .click();
      await expect(page.getByText('Todo enviado')).toBeVisible();
      await openPay(page, page.getByRole('button', { name: 'Cobrar $130.00' }));
      const pay = page.getByRole('dialog', { name: 'Cobrar' });
      await pay.getByLabel('Monto a cobrar').fill('50');
      await pay.getByLabel('Recibido').fill('50');
      await pay.getByRole('button', { name: 'Cobrar $50.00' }).click();
      await expect(page.getByTestId('pay-left')).toHaveText('Falta cobrar $80.00');
      const paid = page.getByRole('dialog', { name: 'Cobrado' });
      await paid.getByRole('button', { name: 'Listo' }).click();
      await expect(paid).toHaveCount(0);

      // "Se fue sin pagar": one tap and the manager's PIN
      await page.getByTestId('walkout-open').click();
      const sheet = page.getByRole('dialog', { name: `Se fue sin pagar · Mesa ${label}` });
      await expect(sheet.getByTestId('walkout-due')).toHaveText('Falta por cobrar $80.00');
      await expect(sheet.getByTestId('walkout-paid')).toHaveText(
        'Ya se cobró $50.00: se queda como venta.',
      );
      await expect(sheet).toContainText('No se le cobra al mesero.');
      const marisol = sheet.getByRole('radio', { name: 'Marisol' });
      if ((await marisol.count()) > 0) await marisol.click();
      await expect(sheet.locator('.pos-void-pad')).toHaveAttribute('data-ready', 'true');
      await typePin(page, '1111');
      await expect(page.getByTestId('sent-toast')).toContainText(
        `Mesa ${label}: cuenta cerrada, el cliente se fue sin pagar. Quedó registrado: $80.00.`,
      );
      await expect(sheet).toHaveCount(0);

      // the corte of her shift: $50.00 of sales, the walkout apart
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await page.getByRole('button', { name: 'Cerrar turno' }).click();
      const count = page.getByRole('dialog', { name: 'Contar el cajón' });
      await count.getByLabel('Cuántos $100.00').fill('1');
      await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
      await expect(page.getByTestId('result-expected')).toHaveText('$150.00');
      const ticket = page.getByTestId('cash-ticket');
      await expect(ticket).toContainText(/Venta neta \(con IVA\)\s+\$50\.00/);
      await expect(ticket).toContainText('SE FUERON SIN PAGAR: 1 · $80.00');
      await expect(ticket).toContainText(
        new RegExp(
          `Mesa\\s+${label}\\s+·\\s+\\S+\\s+·\\s+Marisol\\s+·\\s+\\$80\\.00\\s+\\(cobrado\\s+\\$50\\.00\\)\\s+·\\s+autorizó\\s+Marisol`,
        ),
      );

      // Ventas de hoy, the server's: one more walkout of $80.00, never in the total
      let after = before;
      // TODO: #2012: check Ventas de hoy exactly on a location of its own (other workers sell here).
      await expect
        .poll(
          async () => {
            after = await todayTotal(page);
            return (after.walkouts_count ?? 0) - (before.walkouts_count ?? 0);
          },
          { timeout: 60_000, intervals: [2_000, 5_000] },
        )
        .toBeGreaterThanOrEqual(1);
      // other workers may record walkouts meanwhile; the exact row is proven by her own corte
      expect((after.walkouts_amount ?? 0) - (before.walkouts_amount ?? 0)).toBeGreaterThanOrEqual(
        8000,
      );
      // the $50.00 paid is a sale (other workers may sell meanwhile: at least that much more)
      expect(after.net_sales - before.net_sales).toBeGreaterThanOrEqual(5000);
      await expect(page.getByTestId('today-walkouts')).toHaveText(
        `Se fueron sin pagar: ${String(after.walkouts_count)} · ${money(after.walkouts_amount ?? 0)}`,
      );
    } finally {
      for (const id of dishes) {
        await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
      }
    }
  });
});
