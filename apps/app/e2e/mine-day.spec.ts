import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  lockTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { withLocationLock } from './locationLock';
import { navigation } from './shell-helpers';

/**
 * #1507 (proposed, recommended default "dia-de-negocio-mi-turno"): a waiter's Mi turno counts her
 * business day, not the open cash shift. Beto opens a shift on this tablet; Ana serves her table,
 * Beto charges it with a $10.00 tip; Beto closes the shift. After the tablet's next pulls (which
 * dropped a closed shift's orders before), Ana's Mi turno still counts that sale and tip. The
 * mock is shared, never reset, and always has an open shift of its own (#1511): the table, the
 * dish and this tablet's shift are this test's own, and Mi turno is read as a difference.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const cajaTab = (page: Page) => navigation(page).getByRole('button', { name: 'Caja' });
const mineTab = (page: Page) => navigation(page).getByRole('button', { name: 'Mi turno' });

/** "$1,234.50" to 123450. */
function centavosOf(text: string | null): number {
  const found = /\$([\d,]+)\.(\d{2})/.exec(text ?? '');
  if (found === null) throw new Error(`No amount in "${text ?? ''}"`);
  return Number(`${(found[1] ?? '').replaceAll(',', '')}${found[2] ?? ''}`);
}

/** Ana's Mi turno figures, once its screen is settled (read from the tablet's data). */
async function figures(page: Page): Promise<{ sales: number; tips: number }> {
  await mineTab(page).click();
  const mine = page.getByTestId('mine');
  await expect(mine.getByTestId('mine-sales')).toBeVisible();
  return {
    sales: centavosOf(await mine.getByTestId('mine-sales').textContent()),
    tips: centavosOf(await mine.getByTestId('mine-tips').textContent()),
  };
}

/** Two pulls that end after now: the tablet has pruned what it prunes after a change. */
async function twoPulls(page: Page): Promise<void> {
  const pulled = () =>
    page.waitForResponse((r) => r.url().includes('/v1/pos/sync/pull') && r.ok(), {
      timeout: 30_000,
    });
  await pulled();
  await pulled();
}

test.describe("Mi turno keeps a waiter's day across a cashier's close (#1507)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('her sale and tip stay after the cashier closes the shift', async ({ page }) => {
    // Chromium and Firefox run at once on one mock and both sell as Ana: one at a time, so
    // neither's sale lands in the other's figures (the lock wait is in the time limit)
    test.setTimeout(300_000);
    await withLocationLock(async () => {
      const dish = unique('Pozole');
      let itemId: string | null = null;
      try {
        const label = await giveOwnTable(page);
        const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
        const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
        if (first === undefined) throw new Error('The demo menu has no categories.');
        const made = await page.request.post('/v1/menu/items', {
          headers: OWNER,
          data: { name: dish, category_id: first.id, price: 13700 },
        });
        expect(made.ok()).toBe(true);
        itemId = ((await made.json()) as { id: string }).id;
        await page.addInitScript(() => {
          (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
            print: () => Promise.resolve({ ok: true }),
          };
        });
        await pairByLink(page);

        // Beto opens this tablet's shift.
        await enter(page, 'Beto', '2222');
        await cajaTab(page).click();
        await page.getByLabel('Fondo de caja').fill('1000');
        await page.getByRole('button', { name: 'Abrir turno' }).click();
        await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
        await lockTablet(page);

        // Ana serves her table; her figures before the sale.
        await enter(page, 'Ana', '3333');
        const before = await figures(page);
        await navigation(page).getByRole('button', { name: 'Mesas' }).click();
        await floorDrawn(page);
        await table(page, label).click();
        await orderOpened(page);
        const menu = page.getByRole('region', { name: 'Menú', exact: true });
        await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
        await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
        await expect(page.getByTestId('order-total')).toHaveText('$137.00');
        await page
          .getByRole('region', { name: 'Pedido', exact: true })
          .getByRole('button', { name: /^Enviar/ })
          .click();
        // a waiter's send goes back to the floor, where the table shows what it owes
        await expect(table(page, label)).toContainText('$137.00');
        await lockTablet(page);

        // Beto charges it with a $10.00 tip.
        await enter(page, 'Beto', '2222');
        await floorDrawn(page);
        await table(page, label).click();
        await orderOpened(page);
        await page.getByRole('button', { name: 'Cobrar $137.00' }).click();
        const pay = page.getByRole('dialog', { name: 'Cobrar' });
        await pay.getByRole('button', { name: 'Otra', exact: true }).click();
        await pay.getByLabel('Monto de la propina').fill('10');
        await pay.getByLabel('Recibido').fill('147');
        await pay.getByRole('button', { name: 'Cobrar $147.00' }).click();
        await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
        await page.getByRole('button', { name: 'Listo' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
        await lockTablet(page);

        // Ana sees the sale and the tip.
        await enter(page, 'Ana', '3333');
        await expect
          .poll(async () => (await figures(page)).sales, { timeout: 15_000 })
          .toBe(before.sales + 13700);
        const sold = await figures(page);
        expect(sold.tips).toBe(before.tips + 1000);
        await lockTablet(page);

        // Beto closes the shift.
        await enter(page, 'Beto', '2222');
        await cajaTab(page).click();
        await page.getByRole('button', { name: 'Cerrar turno' }).click();
        const count = page.getByRole('dialog', { name: 'Contar el cajón' });
        await count.getByLabel('Cuántos $500.00').fill('2');
        await count.getByLabel('Cuántos $100.00').fill('1');
        await count.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
        await expect(page.getByTestId('result-counted')).toHaveText('$1,100.00');
        await page.getByRole('button', { name: 'Listo' }).click();
        await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
        await twoPulls(page);
        await lockTablet(page);

        // Ana's Mi turno still counts them.
        await enter(page, 'Ana', '3333');
        const after = await figures(page);
        expect(after.sales).toBe(sold.sales);
        expect(after.tips).toBe(sold.tips);
        // and it says what it counts
        await expect(page.getByTestId('mine-sales-explain')).toContainText(
          'ya se haya cerrado la caja',
        );
      } finally {
        if (itemId !== null) {
          await page.request.delete(`/v1/menu/items/${itemId}`, { headers: OWNER });
        }
      }
    });
  });
});
