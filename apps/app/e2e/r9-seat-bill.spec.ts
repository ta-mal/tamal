import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';
import { withLocationLock } from './locationLock';
import { shot } from './r7-helpers';

/**
 * #1429: the bill of a check split by seat is titled with its seat ("Asiento 1", not "Cuenta 1")
 * and the dish shared by the whole table is a named row of its lines ("Tacos (compartido entre
 * 2)"), not an unnamed row among the sums. The location's seats setting is shared, so each test
 * holds the location lock while it is on.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const SIZES = [
  { name: 'tablet-1280x800', width: 1280, height: 800 },
  { name: 'phone-390x844', width: 390, height: 844 },
] as const;

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const strip = (page: Page) => page.getByRole('group', { name: 'Asiento', exact: true });

async function locationUrl(page: Page): Promise<string> {
  const answer = await page.request.get('/v1/locations', { headers: OWNER });
  const [first] = ((await answer.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo has no location.');
  return `/v1/locations/${first.id}`;
}

async function setSeats(page: Page, url: string, on: boolean) {
  const done = await page.request.patch(url, { headers: OWNER, data: { seats_enabled: on } });
  expect(done.ok()).toBe(true);
}

async function makeDish(page: Page, base: string, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const name = `${base} ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price, modifier_group_ids: [] },
  });
  expect(made.ok()).toBe(true);
  return name;
}

/**
 * Taps a dish and waits for the order to show it (`count` of it on its tile): the first dish
 * makes the order and the screen shifts when it lands, so a seat tapped before that can land on
 * what moved under the finger (TM-1455).
 */
async function tap(page: Page, dish: string, count: number): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(menu(page).getByText(`${String(count)} en el pedido`)).toBeAttached();
  // The notice band that comes with the dish moves the strip too.
  await expect(page.getByText(`1 × ${dish} en el pedido`).first()).toBeVisible();
}

for (const size of SIZES) {
  test(`${size.name}: the by-seat bill says its seat and names the shared dish (#1429)`, async ({
    page,
  }) => {
    test.setTimeout(170_000);
    await withLocationLock(async () => {
      const url = await locationUrl(page);
      await setSeats(page, url, true);
      try {
        await page.setViewportSize(size);
        const label = await giveOwnTable(page);
        const beer = await makeDish(page, 'Cerveza', 4500);
        const tacos = await makeDish(page, 'Tacos', 7500);
        await keepSalesOnTablet(page);
        await pairByLink(page);
        await enter(page, 'Ana', '3333');
        await page
          .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
          .click();
        await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
        await tap(page, tacos, 1); // no seat: for the whole table
        await strip(page).getByRole('button', { name: 'Asiento 1' }).click();
        await tap(page, beer, 1);
        await strip(page).getByRole('button', { name: 'Asiento 2' }).click();
        await tap(page, beer, 2);
        if (size.width <= 720) await page.getByRole('button', { name: /^Ver pedido/ }).click();
        const lines = page
          .getByRole('region', { name: 'Pedido', exact: true })
          .locator('.pos-tline');
        await expect(lines).toHaveCount(3, { timeout: 30_000 });
        await page.getByRole('button', { name: 'Dividir cuenta' }).click();
        const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
        await sheet.getByRole('button', { name: /^Por asiento/ }).click();
        await expect(sheet).toBeHidden();

        const checks = page.getByRole('region', { name: 'Cuentas' });
        await checks.getByRole('button', { name: 'Imprimir' }).first().click();
        await page.getByRole('button', { name: 'Ver cuenta sin enviar' }).click();
        await expect(page.getByTestId('bill-sheet')).toBeVisible();
        await shot(page, 'r9-seat-bill');
        const bill = page.getByRole('dialog', { name: 'Asiento 1' });
        await expect(bill).toBeVisible();
        await expect(page.getByRole('dialog', { name: /^Cuenta 1/ })).toHaveCount(0);
        const shared = bill.getByTestId('bill-shared');
        await expect(shared).toContainText(tacos);
        await expect(shared).toContainText('compartido entre 2');
        await expect(shared).toContainText('$37.50');
        // It is one of the lines, above the sums, not a row among them.
        await expect(bill.locator('.pos-bill-lines').getByTestId('bill-shared')).toHaveCount(1);
        await expect(bill.locator('.pos-bill-lines')).toContainText(beer);
      } finally {
        await setSeats(page, url, false);
      }
    });
  });
}
