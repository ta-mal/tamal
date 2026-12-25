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
 * #1511 (proposed, recommended default "cualquier-turno"): a waiter's tablet charges into the
 * shift it has on hand. This tablet has no shift of its own when Ana (a waiter) charges $137.00
 * cash at her table, so the sale goes into another open shift of the location (the mock always
 * keeps its demo shift open, and other tests leave theirs). Her Mi turno names the shift her cash
 * counts in. Then Beto opens the newest shift on this tablet: Caja lists Ana's cash with the
 * shift it was charged in, and one "Recibir" takes it into his drawer. The mock is shared and
 * never reset: the table, the dish and the tablet (so the shift) are this test's own, and Ana's
 * amounts are read as differences, never as absolutes.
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

/** "$1,234.50" to 123450; 0 when there is no amount. */
function centavosOf(text: string | null): number {
  const found = /\$([\d,]+)\.(\d{2})/.exec(text ?? '');
  return found === null ? 0 : Number(`${(found[1] ?? '').replaceAll(',', '')}${found[2] ?? ''}`);
}

/** On Mi turno: what Ana holds in the open shifts her cash counts in, all of them together. */
async function inOpenShifts(page: Page): Promise<number> {
  const lines = await page.getByTestId('mine-hand-in-shift').allTextContents();
  return lines.map(centavosOf).reduce((a, b) => a + b, 0);
}

async function openMine(page: Page) {
  await mineTab(page).click();
  await expect(page.getByTestId('mine')).toBeVisible();
}

/** Ana charges the dish ($137.00) in cash at her table; the closing notice is gone after. */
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
  // the pointer leaves the notice, so it cannot hold it open, and the notice is gone
  await page.mouse.move(1, 1);
  await expect(page.getByTestId('closed-notice')).toHaveCount(0, { timeout: 20_000 });
}

test.describe("a waiter's cash charged into another open shift (#1511)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('Mi turno names the shift; the newest drawer receives it in one tap', async ({ page }) => {
    test.setTimeout(240_000);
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
        // a printer that prints, so sending the order goes back to the floor
        await page.addInitScript(() => {
          (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
            print: () => Promise.resolve({ ok: true }),
          };
        });
        await keepSalesOnTablet(page);
        await pairByLink(page);

        // No shift on this tablet: Ana's charge goes into another open shift of the location,
        // and her Mi turno names it.
        await anaCharges(page, label, dish);
        await openMine(page);
        await expect.poll(() => inOpenShifts(page)).toBeGreaterThanOrEqual(13700);
        await expect(page.getByTestId('mine-hand-in-shift').first()).toHaveText(
          /^En (la caja de .+|otra caja abierta): \$/,
        );
        await lockTablet(page);

        // Beto opens the newest shift here: Ana's cash shows with the shift it was charged in.
        await enter(page, 'Beto', '2222');
        await cajaTab(page).click();
        await page.getByLabel('Fondo de caja').fill('1000');
        await page.getByRole('button', { name: 'Abrir turno' }).click();
        await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
        const row = page.getByTestId('cash-handin').filter({ hasText: 'Ana' });
        await expect(row).toContainText('Por entregar: Ana $');
        expect(centavosOf(await row.locator('b').textContent())).toBeGreaterThanOrEqual(13700);
        await expect(row.getByTestId('cash-handin-elsewhere').first()).toHaveText(
          /los cobró en (la caja de .+|otra caja abierta)\.$/,
        );
        await row.getByRole('button', { name: 'Recibir el efectivo de Ana' }).click();
        await expect(page.getByTestId('cash-handin').filter({ hasText: 'Ana' })).toHaveCount(0);
        // the receipt is in this drawer's ledger
        await expect(
          page.getByTestId('cash-row').filter({ hasText: 'Entrega de mesero' }).first(),
        ).toBeVisible();
        await lockTablet(page);

        // Ana's Mi turno no longer lists cash of hers in any open shift.
        await enter(page, 'Ana', '3333');
        await floorDrawn(page);
        await openMine(page);
        await expect(page.getByTestId('mine-hand-in-shift')).toHaveCount(0);
      } finally {
        if (itemId !== null) {
          await page.request.delete(`/v1/menu/items/${itemId}`, { headers: OWNER });
        }
        await setCollect(page, url, false);
      }
    });
  });
});
