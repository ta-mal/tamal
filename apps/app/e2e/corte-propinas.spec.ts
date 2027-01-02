import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  lockTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { withLocationLock } from './locationLock';
import { navigation } from './shell-helpers';

/**
 * TM-2298 (proposed, recommended default (blind loop r160)): the corte's tip block adds up, and
 * the close names the tips the drawer still owes the waiter. Where waiters collect, Marisol opens
 * this tablet's own shift with a $500.00 float; Ana sells $170.00 at her table twice: by card with
 * a $25.50 tip, then in cash at the table with a $17.00 tip. Marisol closes counting $500.00: the
 * corte reads Propinas $42.50 = Propina en efectivo $17.00 + Pagadas a meseros $0.00 + Por pagar
 * a meseros $25.50, and the close says "Debes $25.50 de propinas a Ana.". The shift is this
 * tablet's alone (a new device each run), so its corte holds only these two sales; the location
 * setting is taken under the location lock and put back.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const cajaTab = (page: Page) => navigation(page).getByRole('button', { name: 'Caja' });

async function locationUrl(page: Page): Promise<string> {
  const answer = await page.request.get('/v1/locations', { headers: OWNER });
  const [first] = ((await answer.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo has no location.');
  return `/v1/locations/${first.id}`;
}

async function setCollect(page: Page, url: string, on: boolean) {
  const done = await page.request.patch(url, { headers: OWNER, data: { waiters_collect: on } });
  expect(done.ok()).toBe(true);
}

/** What the native shell does: takes every document, so a send returns to Mesas. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

/** Ana sells the dish at her table and charges it, with a typed tip. */
async function sells(page: Page, label: string, dish: string, how: 'cash' | 'card', tip: string) {
  await navigation(page).getByRole('button', { name: 'Mesas' }).click();
  await floorDrawn(page);
  await table(page, label).click();
  await orderOpened(page);
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
  await expect(page.getByTestId('order-total')).toHaveText('$170.00');
  await page
    .getByRole('region', { name: 'Pedido', exact: true })
    .getByRole('button', { name: /^Enviar/ })
    .click();
  await expect(table(page, label)).toContainText('$170.00');
  await table(page, label).click();
  await page.getByRole('button', { name: 'Cobrar $170.00' }).click();
  const sheet = page.getByRole('dialog', { name: 'Cobrar' });
  await expect(sheet).toBeVisible();
  if (how === 'card') await sheet.getByRole('radio', { name: 'Tarjeta' }).check();
  await sheet.getByRole('button', { name: 'Otra', exact: true }).click();
  await sheet.getByLabel('Monto de la propina').fill(tip);
  const notice = page.getByTestId('closed-notice');
  if (how === 'cash') {
    // the one-tap exact payment closes the sheet by itself
    await sheet.getByRole('button', { name: 'Exacto', exact: true }).click();
    await expect(notice).toContainText('Cuenta cerrada');
  } else {
    await sheet.getByLabel(/Últimos 4 dígitos/).fill('4242');
    await sheet.getByRole('button', { name: /^Cobrar \$195\.50/ }).click();
    await expect(notice).toContainText('Cuenta cerrada');
    await expect(notice).not.toContainText('Imprimiendo el recibo');
    await page.getByRole('button', { name: 'Listo' }).click();
  }
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
}

test.describe('the corte tip block adds up and the close names the owed tips (TM-2298)', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('$42.50 = $17.00 + $0.00 + $25.50, and "Debes $25.50 de propinas a Ana."', async ({
    page,
  }, info) => {
    test.setTimeout(300_000);
    await withLocationLock(async () => {
      const url = await locationUrl(page);
      await setCollect(page, url, true);
      try {
        const label = await giveOwnTable(page);
        const dish = `Arrachera ${Math.random().toString(36).slice(2, 7)}`;
        const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
        const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
        if (first === undefined) throw new Error('The demo menu has no categories.');
        const made = await page.request.post('/v1/menu/items', {
          headers: OWNER,
          data: { name: dish, category_id: first.id, price: 17000 },
        });
        expect(made.ok()).toBe(true);
        const dishId = ((await made.json()) as { id: string }).id;
        try {
          await plugPrinter(page);
          await keepSalesOnTablet(page);
          await pairByLink(page);

          // Marisol opens this tablet's shift with a $500.00 float.
          await enter(page, 'Marisol', '1111');
          await cajaTab(page).click();
          await page.getByLabel('Fondo de caja').fill('500');
          await page.getByRole('button', { name: 'Abrir turno' }).click();
          await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
          await lockTablet(page);

          // Ana: by card with a $25.50 tip, then in cash at the table with a $17.00 tip.
          await enter(page, 'Ana', '3333');
          await floorDrawn(page);
          await sells(page, label, dish, 'card', '25.50');
          await sells(page, label, dish, 'cash', '17');
          await lockTablet(page);

          // Marisol closes, counting the float: Ana's $170.00 is still with her.
          await enter(page, 'Marisol', '1111');
          await cajaTab(page).click();
          await page.getByRole('button', { name: 'Cerrar turno' }).click();
          const counting = page.getByRole('dialog', { name: 'Contar el cajón' });
          await expect(counting).toBeVisible();
          await counting.getByLabel('Cuántos $500.00').fill('1');
          await counting.getByRole('button', { name: 'Cerrar y ver el corte' }).click();
          await expect(page.getByTestId('result-difference')).toHaveText('Cuadra');

          // The close names the card tip the drawer owes her, beside her cash to hand in.
          await expect(page.getByTestId('result-tips-owed')).toHaveText(
            'Debes $25.50 de propinas a Ana.',
          );
          await expect(page.getByTestId('result-owed')).toContainText('$170.00');

          // The corte's tip block adds up.
          const corte = page.getByTestId('cash-ticket');
          await expect(corte).toContainText(/Propinas\s+\$42\.50/);
          const text = (await corte.textContent()) ?? '';
          expect(text).toMatch(/ {3}Propina en efectivo\s+\$17\.00\n\s+\(se la quedó el mesero\)/);
          expect(text).toMatch(/ {3}Pagadas a meseros\s+\$0\.00/);
          expect(text).toMatch(/ {3}Por pagar a meseros\s+\$25\.50/);
          expect(text).not.toMatch(/ {3}Otras\s/);
          await page.screenshot({ path: info.outputPath('corte-propinas.png') });
        } finally {
          await page.request.delete(`/v1/menu/items/${dishId}`, { headers: OWNER });
        }
      } finally {
        await setCollect(page, url, false);
      }
    });
  });
});
