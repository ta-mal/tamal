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
import { handInRow } from './handInRows';
import { withLocationLock } from './locationLock';
import { navigation } from './shell-helpers';

/**
 * #1474 (proposed, recommended default): the cash a waiter still holds at the close. Beto opens a
 * shift on this tablet; Ana (a waiter) charges $137.00 cash at her table. On Beto's close sheet
 * the cash is listed with its own "Recibir" and the close waits; one tap there receives it. Ana
 * charges again; Marisol (a manager) closes leaving it, the sheet says what stays "por entregar",
 * and Ana's Mi turno says that part is from a closed corte. #1487: Beto opens the next shift, Caja
 * lists "De un corte cerrado: Ana", its Recibir takes Marisol's PIN, and Ana's Mi turno drops the
 * closed corte's part. The mock is shared and never reset:
 * the table, the dish and the tablet (so the shift) are this test's own, and Mi turno is read as a
 * difference, never as an absolute.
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

/** "$1,234.50" to 123450; 0 when there is no amount. */
function centavosOf(text: string | null): number {
  const found = /\$([\d,]+)\.(\d{2})/.exec(text ?? '');
  return found === null ? 0 : Number(`${(found[1] ?? '').replaceAll(',', '')}${found[2] ?? ''}`);
}

/** Ana's Mi turno: what it says she holds, and the part from a closed corte. */
async function holds(page: Page): Promise<{ all: number; closed: number }> {
  await mineTab(page).click();
  await expect(page.getByTestId('mine')).toBeVisible();
  // #1576: the amount to hand in is its own figure; the card also says whose tips are whose
  const amount = page.getByTestId('mine-hand-in-amount');
  if ((await amount.count()) === 0) return { all: 0, closed: 0 };
  const all = centavosOf(await amount.textContent());
  const part = page.getByTestId('mine-hand-in-closed');
  return { all, closed: (await part.count()) === 0 ? 0 : centavosOf(await part.textContent()) };
}

/** Ana charges the dish ($137.00) in cash at her table, then the tablet is locked. */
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

test.describe("a waiter's cash at the close (#1474, #1487)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('the close sheet receives it; a manager may close leaving it; the next shift receives it with a manager PIN', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await withLocationLock(async () => {
      const url = await locationUrl(page);
      await setCollect(page, url, true);
      const dish = unique('Costilla');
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

        // Beto's close sheet: the cash is listed with its own Recibir, and the close waits.
        await enter(page, 'Beto', '2222');
        await cajaTab(page).click();
        await page.getByRole('button', { name: 'Cerrar turno' }).click();
        const sheet = countSheet(page);
        await sheet.getByLabel('Cuántos $500.00').fill('2');
        await expect(sheet.getByTestId('close-handins-note')).toContainText(
          'Recibe el efectivo de meseros antes de cerrar',
        );
        const close = sheet.getByRole('button', { name: 'Cerrar y ver el corte' });
        await expect(close).toBeDisabled();
        // the list is the location's (#1754): other waiters' tips may be on it, not holding the close
        const anas = handInRow(sheet, 'Ana');
        await expect(anas).toContainText('Por entregar: Ana $137.00');
        await anas.getByRole('button', { name: 'Recibir el efectivo de Ana' }).click();
        await expect(anas).toHaveCount(0);
        await expect(sheet.getByTestId('close-handins-note')).toHaveCount(0);
        await expect(close).toBeEnabled();
        await sheet.getByRole('button', { name: 'Cancelar', exact: true }).click();
        await expect(sheet).toHaveCount(0);
        await lockTablet(page);

        // Ana charges again; her Mi turno is read before the close.
        await anaCharges(page, label, dish);
        const before = await holds(page);
        await lockTablet(page);

        // Marisol, a manager, closes leaving it: the sheet says what stays to hand over.
        await enter(page, 'Marisol', '1111');
        await cajaTab(page).click();
        await page.getByRole('button', { name: 'Cerrar turno' }).click();
        await countSheet(page).getByLabel('Cuántos $500.00').fill('2');
        await countSheet(page).getByLabel('Cuántos $100.00').fill('1');
        await expect(countSheet(page).getByTestId('close-handins-note')).toContainText(
          'Si cierras así, $137.00 quedan por entregar en el corte.',
        );
        await countSheet(page).getByRole('button', { name: 'Cerrar y ver el corte' }).click();
        await expect(page.getByTestId('result-counted')).toHaveText('$1,100.00');
        await page.getByRole('button', { name: 'Listo' }).click();
        await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible();
        await lockTablet(page);

        // Ana's Mi turno: the same cash, now from a closed corte.
        await enter(page, 'Ana', '3333');
        await floorDrawn(page);
        const after = await holds(page);
        expect(after.all).toBe(before.all);
        expect(after.closed).toBe(before.closed + 13700);
        await expect(page.getByTestId('mine-hand-in-closed')).toContainText(
          'son de un corte ya cerrado',
        );
        await lockTablet(page);

        // #1487: Beto opens the next shift; the closed corte's cash shows there, and its Recibir
        // asks a manager's PIN. Everything closed cortes left with Ana is received in one go.
        await enter(page, 'Beto', '2222');
        await cajaTab(page).click();
        await page.getByLabel('Fondo de caja').fill('200');
        await page.getByRole('button', { name: 'Abrir turno' }).click();
        await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
        const left = page.getByTestId('cash-left-handin').filter({ hasText: 'Ana' });
        await expect(left).toContainText('De un corte cerrado: Ana $');
        expect(centavosOf(await left.textContent())).toBeGreaterThanOrEqual(13700);
        await left
          .getByRole('button', { name: 'Recibir el efectivo de Ana de un corte cerrado' })
          .click();
        const ask = page.getByRole('dialog', { name: 'Recibir de un corte cerrado' });
        await expect(ask).toContainText('Entra al conteo de este cajón');
        await ask.getByRole('radio', { name: 'Marisol' }).click();
        // the pad is ready (settled) before the first digit
        await expect(ask.getByRole('radio', { name: 'Marisol' })).toHaveAttribute(
          'aria-checked',
          'true',
        );
        await expect(ask).toContainText('su PIN para recibir este efectivo.');
        await typePin(page, '1111');
        await expect(ask).toHaveCount(0);
        await expect(page.getByTestId('cash-left-handin').filter({ hasText: 'Ana' })).toHaveCount(
          0,
        );
        // the receipt is in this drawer's ledger
        await expect(
          page.getByTestId('cash-row').filter({ hasText: 'Entrega de mesero' }),
        ).toHaveCount(1);
        await lockTablet(page);

        // Ana's Mi turno no longer says she holds a closed corte's cash.
        await enter(page, 'Ana', '3333');
        await floorDrawn(page);
        const handed = await holds(page);
        expect(handed.closed).toBe(0);
        expect(handed.all).toBe(after.all - after.closed);
      } finally {
        if (itemId !== null) {
          await page.request.delete(`/v1/menu/items/${itemId}`, { headers: OWNER });
        }
        await setCollect(page, url, false);
      }
    });
  });
});
