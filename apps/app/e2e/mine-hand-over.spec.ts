import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  lockTablet,
  openPay,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { withLocationLock } from './locationLock';
import { navigation } from './shell-helpers';

/**
 * #1640 (proposed, recommended default "venta-por-cobro"), waiter loop round 17: Ana charges half
 * of her $150.00 table by card with a $7.50 tip, hands the table to Beto from Mi turno, and Beto
 * charges the other $75.00 in cash. Each one's Mi turno credits the payment's sale and tip to who
 * held the table when it was taken: Ana $75.00 and the $7.50 tip, Beto $75.00 and no tip; each
 * says with whom the table was shared. The sales stay on this tablet (`keepSalesOnTablet`) and the
 * table is the test's own (`giveOwnTable`); the mock is shared and never reset, so the figures are
 * read before and after, as deltas.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const mineTab = (page: Page) => navigation(page).getByRole('button', { name: 'Mi turno' });
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

/** "$1,234.50" to 123450. */
function centavosOf(text: string | null): number {
  const found = /\$([\d,]+)\.(\d{2})/.exec(text ?? '');
  if (found === null) throw new Error(`No amount in "${text ?? ''}"`);
  return Number(`${(found[1] ?? '').replaceAll(',', '')}${found[2] ?? ''}`);
}

/** Mi turno, settled: "Mis ventas" and "Mis propinas". */
async function figures(page: Page) {
  await mineTab(page).click();
  await expect(page.getByTestId('mine-sales')).toBeVisible();
  return {
    sales: centavosOf(await page.getByTestId('mine-sales').textContent()),
    tips: centavosOf(await page.getByTestId('mine-tips').textContent()),
  };
}

async function toFloor(page: Page) {
  await navigation(page).getByRole('button', { name: 'Mesas' }).click();
  await floorDrawn(page);
}

for (const [name, viewport] of [
  ['tablet 1024x768', { width: 1024, height: 768 }],
  ['phone 390x844', { width: 390, height: 844 }],
] as const) {
  test.describe(`Mi turno after a half-paid table is handed over, ${name} (#1640)`, () => {
    test.use({ viewport });

    test('Ana keeps her $75.00 and her $7.50 tip; Beto gets his $75.00', async ({ page }, info) => {
      test.setTimeout(300_000);
      await withLocationLock(async () => {
        const answer = await page.request.get('/v1/locations', { headers: OWNER });
        const [first] = ((await answer.json()) as { items: { id: string }[] }).items;
        if (first === undefined) throw new Error('The demo has no location.');
        const url = `/v1/locations/${first.id}`;
        const collect = async (on: boolean) => {
          const done = await page.request.patch(url, {
            headers: OWNER,
            data: { waiters_collect: on },
          });
          expect(done.ok()).toBe(true);
        };
        await collect(true);
        try {
          const label = await giveOwnTable(page);
          const dish = unique('Parrillada');
          const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
          const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
          if (category === undefined) throw new Error('The demo menu has no categories.');
          const made = await page.request.post('/v1/menu/items', {
            headers: OWNER,
            data: { name: dish, category_id: category.id, price: 15000 },
          });
          expect(made.ok()).toBe(true);
          const dishId = ((await made.json()) as { id: string }).id;
          try {
            await plugPrinter(page);
            await keepSalesOnTablet(page);
            await pairByLink(page);

            // Beto opens the shift on this tablet; his figures before.
            await enter(page, 'Beto', '2222');
            await navigation(page).getByRole('button', { name: 'Caja' }).click();
            await page.getByLabel('Fondo de caja').fill('1000');
            await page.getByRole('button', { name: 'Abrir turno' }).click();
            await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
            const betoBefore = await figures(page);
            await lockTablet(page);

            // Ana: the dish, then half by card with a $7.50 tip.
            await enter(page, 'Ana', '3333');
            await floorDrawn(page);
            const anaBefore = await figures(page);
            await toFloor(page);
            await table(page, label).click();
            await orderOpened(page);
            const menu = page.getByRole('region', { name: 'Menú', exact: true });
            await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
            await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
            await expect(page.getByTestId('order-total')).toHaveText('$150.00');
            await page
              .getByRole('region', { name: 'Pedido', exact: true })
              .getByRole('button', { name: /^Enviar/ })
              .click();
            await expect(table(page, label)).toContainText('$150.00');
            await table(page, label).click();
            await openPay(page, page.getByRole('button', { name: 'Cobrar $150.00', exact: true }));
            const sheet = pay(page);
            await sheet.getByRole('button', { name: 'Entre 2' }).click();
            await expect(sheet.getByLabel('Monto a cobrar')).toHaveValue('75.00');
            await sheet.getByRole('radio', { name: 'Tarjeta' }).check();
            await sheet.getByRole('button', { name: 'Otra', exact: true }).click();
            await sheet.getByLabel('Monto de la propina').fill('7.50');
            await sheet.getByRole('button', { name: 'Cobrar $82.50' }).click();
            await expect(page.getByRole('dialog', { name: 'Cobrado' })).toContainText(
              'Falta cobrar $75.00',
            );
            await page.getByRole('button', { name: 'Listo' }).click();
            await expect(page.getByTestId('order-due')).toHaveText('$75.00');
            await leaveOrder(page);
            await floorDrawn(page);

            // Mi turno, Cambiar mesero, Beto: 2 taps.
            await mineTab(page).click();
            const row = page
              .getByTestId('mine')
              .locator('.mine-table', { hasText: `Mesa ${label}` });
            await row.getByRole('button', { name: 'Cambiar mesero' }).click();
            await page.getByRole('button', { name: 'Beto', exact: true }).click();
            await expect(page.getByTestId('mine-done')).toContainText('pasó a Beto');
            await expect(row).toHaveCount(0);
            await lockTablet(page);

            // Beto takes the other $75.00 in cash; the table closes.
            await enter(page, 'Beto', '2222');
            await toFloor(page);
            await expect(table(page, label)).toContainText('Por cobrar $75.00');
            await table(page, label).click();
            await orderOpened(page);
            await openPay(page, page.getByRole('button', { name: 'Cobrar $75.00', exact: true }));
            await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
            const notice = page.getByTestId('closed-notice');
            await expect(notice).toContainText('Cuenta cerrada');
            await expect(notice).not.toContainText('Imprimiendo el recibo');
            await page.getByRole('button', { name: 'Listo' }).click();
            await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });

            // Beto's Mi turno: his $75.00, no tip, and who handed him the table.
            await expect
              .poll(async () => (await figures(page)).sales)
              .toBe(betoBefore.sales + 7500);
            expect((await figures(page)).tips).toBe(betoBefore.tips);
            const his = page.getByTestId('mine-handed-bill').filter({ hasText: `Mesa ${label}` });
            await expect(his).toHaveText(`Mesa ${label} · $75.00 tuyos · te la pasó Ana`);
            await page
              .locator('.mine-sales')
              .screenshot({ path: info.outputPath('beto-mi-turno.png') });
            await lockTablet(page);

            // Ana's Mi turno: her $75.00 and her $7.50 tip.
            await enter(page, 'Ana', '3333');
            await floorDrawn(page);
            const ana = await figures(page);
            expect(ana.sales).toBe(anaBefore.sales + 7500);
            expect(ana.tips).toBe(anaBefore.tips + 750);
            const hers = page.getByTestId('mine-handed-bill').filter({ hasText: `Mesa ${label}` });
            await expect(hers).toHaveText(
              `Mesa ${label} · $75.00 cobrados antes de pasarla a Beto`,
            );
            await expect(page.getByTestId('mine-sales-explain')).toContainText(
              'mientras eran tuyas',
            );
            await page
              .locator('.mine-sales')
              .screenshot({ path: info.outputPath('ana-mi-turno.png') });
          } finally {
            await page.request.delete(`/v1/menu/items/${dishId}`, { headers: OWNER });
          }
        } finally {
          await collect(false);
        }
      });
    });
  });
}
