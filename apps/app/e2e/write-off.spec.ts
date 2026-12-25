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
 * #1502 (proposed, recommended default "dar-por-perdido"): a manager writes off a closed corte's
 * cash nobody will hand over. Beto opens a shift on this tablet; Ana (a waiter) charges $137.00
 * cash at her table; Marisol (a manager) closes leaving it. Beto opens the next shift: Caja lists
 * "De un corte cerrado: Ana", its "Dar por perdido" asks why, then Marisol's PIN; the row goes,
 * the drawer's ledger lists it as "Dado por perdido" with no "Corregir", and Ana's Mi turno says it
 * was written off instead of owed. The mock is shared and never reset: the table, the dish and the
 * tablet (so the shift) are this test's own, and the location setting is changed under its lock.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const cajaTab = (page: Page) => navigation(page).getByRole('button', { name: 'Caja' });
const mineTab = (page: Page) => navigation(page).getByRole('button', { name: 'Mi turno' });
const countSheet = (page: Page) => page.getByRole('dialog', { name: 'Contar el cajón' });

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

/** Ana charges the dish ($137.00) in cash at her table. */
async function anaCharges(page: Page, label: string, dish: string) {
  await enter(page, 'Ana', '3333');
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
  await page
    .getByRole('dialog', { name: 'Cobrar' })
    .getByRole('button', { name: 'Exacto', exact: true })
    .click();
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
}

test.describe('a manager writes off a closed corte’s cash (#1502)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('Dar por perdido takes a reason and a manager PIN; Caja, the ledger and Mi turno show it written off', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await withLocationLock(async () => {
      const url = await locationUrl(page);
      await setCollect(page, url, true);
      const dish = unique('Barbacoa');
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
        await keepSalesOnTablet(page);
        await pairByLink(page);

        await enter(page, 'Beto', '2222');
        await cajaTab(page).click();
        await page.getByLabel('Fondo de caja').fill('1000');
        await page.getByRole('button', { name: 'Abrir turno' }).click();
        await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
        await lockTablet(page);

        await anaCharges(page, label, dish);
        await lockTablet(page);

        // Marisol, a manager, closes leaving Ana's cash.
        await enter(page, 'Marisol', '1111');
        await cajaTab(page).click();
        await page.getByRole('button', { name: 'Cerrar turno' }).click();
        await countSheet(page).getByLabel('Cuántos $500.00').fill('2');
        await expect(countSheet(page).getByTestId('close-handins-note')).toContainText(
          'Si cierras así, $137.00 quedan por entregar en el corte.',
        );
        await countSheet(page).getByRole('button', { name: 'Cerrar y ver el corte' }).click();
        await expect(page.getByTestId('result-counted')).toHaveText('$1,000.00');
        await page.getByRole('button', { name: 'Listo' }).click();
        await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
        await lockTablet(page);

        // Beto opens the next shift: the closed corte's cash is listed with "Dar por perdido".
        await enter(page, 'Beto', '2222');
        await cajaTab(page).click();
        await page.getByLabel('Fondo de caja').fill('200');
        await page.getByRole('button', { name: 'Abrir turno' }).click();
        await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
        const left = page.getByTestId('cash-left-handin').filter({ hasText: 'Ana' });
        await expect(left).toContainText('De un corte cerrado: Ana $');
        await left
          .getByRole('button', { name: 'Dar por perdido el efectivo de Ana de un corte cerrado' })
          .click();
        const ask = page.getByRole('dialog', { name: 'Dar por perdido' });
        await expect(ask).toContainText('No entra al cajón y ya no se le pide.');
        // Beto may not reopen: the reason first, then a manager's PIN
        await ask.getByRole('radio', { name: 'Ya no trabaja aquí' }).click();
        await expect(ask.getByRole('radio', { name: 'Ya no trabaja aquí' })).toHaveAttribute(
          'aria-checked',
          'true',
        );
        await ask.getByRole('radio', { name: 'Marisol' }).click();
        await expect(ask.getByRole('radio', { name: 'Marisol' })).toHaveAttribute(
          'aria-checked',
          'true',
        );
        await expect(ask).toContainText('su PIN para darlo por perdido.');
        await typePin(page, '1111');
        await expect(ask).toHaveCount(0);
        await expect(page.getByTestId('cash-left-handin').filter({ hasText: 'Ana' })).toHaveCount(
          0,
        );
        // the ledger says what happened, and a write-off has nothing to correct
        const row = page.getByTestId('cash-row').filter({ hasText: 'Dado por perdido' });
        await expect(row).toHaveCount(1);
        await expect(row).toContainText('Ya no trabaja aquí');
        await expect(row.getByRole('button', { name: 'Corregir' })).toHaveCount(0);
        await lockTablet(page);

        // Ana's Mi turno: no closed corte's cash owed, and the write-off said.
        await enter(page, 'Ana', '3333');
        await floorDrawn(page);
        await mineTab(page).click();
        await expect(page.getByTestId('mine')).toBeVisible();
        await expect(page.getByTestId('mine-written-off')).toContainText(
          'Un gerente dio por perdidos $',
        );
        await expect(page.getByTestId('mine-hand-in-closed')).toHaveCount(0);
      } finally {
        if (itemId !== null) {
          await page.request.delete(`/v1/menu/items/${itemId}`, { headers: OWNER });
        }
        await setCollect(page, url, false);
      }
    });
  });
});
