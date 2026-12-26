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
  typePin,
} from './helpers';
import { withLocationLock } from './locationLock';
import { navigation } from './shell-helpers';

/**
 * #1592 (proposed, recommended default "pagada-sin-ganar"): Ana (PIN 3333) charges her table
 * $137.00 by card with a $20.00 tip; Beto (2222) opens the shift and pays her the tip at Caja
 * ("Pagar"). Then Beto reopens the bill and reverses the card with Marisol's PIN (1111): before
 * the PIN, "Revertir" says the tip was already paid to Ana in cash. Marisol's Caja lists it as
 * paid and reversed, and Ana's Mi turno says it in words. Nothing is owed to Ana again. Sales stay
 * on the tablet; the table, the dish and the device are the test's own.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const cajaTab = (page: Page) => navigation(page).getByRole('button', { name: 'Caja' });
const mineTab = (page: Page) => navigation(page).getByRole('button', { name: 'Mi turno' });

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

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

/** Ana sells the dish at her table and charges it by card with a $20.00 tip. */
async function soldByCard(page: Page, label: string, dish: string): Promise<void> {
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
  await expect(table(page, label)).toContainText('$137.00');
  await table(page, label).click();
  await page.getByRole('button', { name: 'Cobrar $137.00' }).click();
  const sheet = page.getByRole('dialog', { name: 'Cobrar' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('radio', { name: 'Tarjeta' }).check();
  await sheet.getByRole('button', { name: 'Otra', exact: true }).click();
  await sheet.getByLabel('Monto de la propina').fill('20');
  await sheet.getByLabel(/Últimos 4 dígitos/).fill('4242');
  await sheet.getByRole('button', { name: /^Cobrar \$157\.00/ }).click();
  const notice = page.getByTestId('closed-notice');
  await expect(notice).toContainText('Cuenta cerrada');
  await expect(notice).not.toContainText('Imprimiendo el recibo');
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
}

test.describe('a card tip paid to the waiter and then reversed (#1592)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('Revertir warns before the PIN; the manager sees it on Caja; Ana reads it on Mi turno', async ({
    page,
  }, info) => {
    test.setTimeout(300_000);
    await withLocationLock(async () => {
      const url = await locationUrl(page);
      await setCollect(page, url, true);
      try {
        const label = await giveOwnTable(page);
        const dish = unique('Barbacoa');
        const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
        const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
        if (first === undefined) throw new Error('The demo menu has no categories.');
        const made = await page.request.post('/v1/menu/items', {
          headers: OWNER,
          data: { name: dish, category_id: first.id, price: 13700 },
        });
        expect(made.ok()).toBe(true);
        const dishId = ((await made.json()) as { id: string }).id;
        try {
          await plugPrinter(page);
          await keepSalesOnTablet(page);
          await pairByLink(page);

          // Beto opens the shift on this tablet.
          await enter(page, 'Beto', '2222');
          await cajaTab(page).click();
          await page.getByLabel('Fondo de caja').fill('1000');
          await page.getByRole('button', { name: 'Abrir turno' }).click();
          await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
          await lockTablet(page);

          await enter(page, 'Ana', '3333');
          await soldByCard(page, label, dish);
          await lockTablet(page);

          // Beto pays Ana her card tip from the drawer: one tap.
          await enter(page, 'Beto', '2222');
          await cajaTab(page).click();
          // (the shared mock may owe her other tips too: the row pays them all)
          const row = page.getByTestId('cash-handin').filter({ hasText: 'Ana' });
          await expect(row.getByTestId('cash-handin-tips')).toBeVisible();
          await row.getByRole('button', { name: /^Pagar las propinas .*de Ana$/ }).click();
          await expect(row).toHaveCount(0);
          await expect(
            page.getByTestId('cash-row').filter({ hasText: 'Propinas pagadas a mesero' }),
          ).toHaveCount(1);

          // Beto reopens the bill and reverses the card with Marisol's PIN.
          await navigation(page).getByRole('button', { name: 'Mesas' }).click();
          await floorDrawn(page);
          await page.getByTestId('closed-checks').locator('.pos-card', { hasText: label }).click();
          await expect(page.getByText('Cuenta cerrada', { exact: true })).toBeVisible();
          await page.getByRole('button', { name: 'Reabrir cuenta' }).click();
          const reopen = page.getByRole('dialog', { name: /^Reabrir la cuenta / });
          await expect(reopen).toBeVisible();
          await reopen.getByRole('radio', { name: 'El pago con tarjeta no pasó' }).click();
          await reopen.getByRole('radio', { name: 'Marisol' }).click();
          await typePin(page, '1111');
          await expect(reopen).toHaveCount(0);
          const strip = page.getByRole('region', { name: 'Cobros de la cuenta' });
          await expect(strip).toContainText('Tarjeta $137.00');
          await strip.getByRole('button', { name: 'Revertir' }).click();
          const reverse = page.getByRole('dialog', { name: /^Revertir el cobro de Tarjeta/ });
          await expect(reverse).toBeVisible();
          const warning = reverse.getByTestId('reverse-tip-paid-out');
          await expect(warning).toHaveText(
            'La propina de $20.00 ya se le pagó en efectivo a Ana. Si reviertes, queda en el corte como pagada y revertida, y el gerente decide si la devuelve.',
          );
          await reverse.screenshot({ path: info.outputPath('revertir.png') });
          await reverse.getByRole('radio', { name: 'El pago con tarjeta no pasó' }).click();
          await reverse.getByRole('radio', { name: 'Marisol' }).click();
          await typePin(page, '1111');
          await expect(reverse).toHaveCount(0);
          await expect(strip).toContainText('Revertido');
          await lockTablet(page);

          // Marisol, the manager, sees it on Caja; nothing is owed to Ana again.
          await enter(page, 'Marisol', '1111');
          await cajaTab(page).click();
          const flagged = page.getByTestId('cash-tip-reversed');
          await expect(flagged).toHaveCount(1);
          await expect(flagged).toHaveText(/^Propina pagada y revertida: Ana \$20\.00 \(.+\)$/);
          await expect(page.getByTestId('cash-tips-reversed')).toContainText(
            'el gerente decide si la devuelve',
          );
          await page
            .getByTestId('cash-tips-reversed')
            .screenshot({ path: info.outputPath('caja-flag.png') });
          await lockTablet(page);

          // Ana's Mi turno says it in plain words.
          await enter(page, 'Ana', '3333');
          await floorDrawn(page);
          await mineTab(page).click();
          await expect(page.getByTestId('mine-sales')).toBeVisible();
          await expect(page.getByTestId('mine-tips-paid-reversed')).toContainText(
            /^Propinas de cobros revertidos \(.+\): \$20\.00, ya te las pagaron\. Tu gerente decide si las devuelves\.$/,
          );
        } finally {
          await page.request.delete(`/v1/menu/items/${dishId}`, { headers: OWNER });
        }
      } finally {
        await setCollect(page, url, false);
      }
    });
  });
});
