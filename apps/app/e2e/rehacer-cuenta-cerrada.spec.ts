import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink, tapDish } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #2095 (waiter loop r113): "Rehacer" on a closed (paid) bill. A table split in two, each part
 * paid, opened again from "Cuentas cerradas": Rehacer on a dish, a chip, "Enviar a cocina" (3
 * taps, no PIN) sends a REHACER ticket to Cocina, a note says the bill is still paid, and the bill
 * stays closed with the same total. Against the shared mock with a table, a tablet and dishes of
 * its own; the sale stays on the tablet (`keepSalesOnTablet`) and the dishes are taken off the
 * menu when the test ends.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
/** The dishes this test made, taken off the shared menu when it ends. */
const dishIds: string[] = [];
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const cobrar = (page: Page) => page.locator('.pos-pay-button');

async function makeDish(page: Page, name: string, price: number): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  dishIds.push(((await made.json()) as { id: string }).id);
}

async function tap(target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  await expect(target).toBeEnabled();
  await target.click();
}

/** One part of the split paid exactly, from the order screen. */
async function payPart(page: Page): Promise<void> {
  await openPay(page, cobrar(page));
  const sheet = page.getByRole('dialog', { name: 'Cobrar' });
  await tap(sheet.getByRole('button', { name: /Exacto/ }));
}

/** Its own table: two dishes sent, split in two, both parts paid; on the closed bill. */
async function paidSplitBill(page: Page): Promise<{ dish: string; label: string }> {
  await page.setViewportSize({ width: 1024, height: 768 });
  const label = await giveOwnTable(page);
  const dish = unique('Quesadilla');
  const drink = unique('Agua de jamaica');
  await makeDish(page, dish, 8500);
  await makeDish(page, drink, 4500);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  for (const name of [dish, drink]) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  }
  await expect(page.getByTestId('order-total')).toHaveText('$130.00');
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Volver a la mesa' }).click();

  await tap(page.getByRole('button', { name: 'Dividir cuenta' }));
  const split = page.getByRole('dialog', { name: 'Dividir cuenta' });
  await tap(split.getByRole('button', { name: 'Entre 2' }));
  await payPart(page);
  await expect(page.getByRole('dialog', { name: 'Cobrado' })).toContainText('Falta cobrar $65.00');
  await tap(page.getByRole('button', { name: 'Listo' }));
  await expect(page.getByTestId('order-due')).toHaveText('$65.00');
  await payPart(page);
  await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await tap(page.getByRole('button', { name: 'Listo' }));

  await tap(page.getByTestId('closed-checks').locator('.pos-card', { hasText: label }));
  await expect(page.getByTestId('closed-account')).toBeVisible();
  await expect(page.getByTestId('closed-total')).toHaveText('$130.00');
  return { dish, label };
}

test.describe('"Rehacer" on a closed bill (#2095)', () => {
  test.afterEach(async ({ request }) => {
    for (const id of dishIds.splice(0)) {
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });

  test('a paid split bill: 3 taps send a REHACER to Cocina and the bill stays paid', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const { dish, label } = await paidSplitBill(page);
    const account = page.getByTestId('closed-account');

    let taps = 0;
    const counted = async (target: Locator) => {
      taps += 1;
      await tap(target);
    };
    await counted(account.getByRole('button', { name: `Rehacer ${dish}`, exact: true }));
    const sheet = page.getByRole('dialog', { name: `Rehacer ${dish}` });
    await expect(sheet).toContainText('Se manda otra vez a cocina. El precio no cambia.');
    await expect(sheet).not.toContainText('PIN');
    const chip = sheet.getByRole('button', { name: 'Sin cebolla', exact: true });
    await counted(chip);
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await counted(sheet.getByRole('button', { name: 'Enviar a cocina' }));
    await expect(sheet).toHaveCount(0);
    expect(taps).toBe(3);

    // Still the closed bill, paid, with the same total and nothing new to charge.
    await expect(account.getByTestId('remake-note')).toHaveText(
      'Se mandó a cocina otra vez. La cuenta sigue pagada.',
    );
    await expect(account).toBeVisible();
    await expect(page.getByTestId('closed-total')).toHaveText('$130.00');
    await expect(page.locator('.pos-pay-button')).toHaveCount(0);

    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(page.getByTestId('cocina')).toBeVisible();
    const remake = page
      .getByTestId('cocina-ticket')
      .filter({ hasText: dish })
      .filter({ has: page.getByTestId('cocina-remake-tag') });
    await expect(remake).toHaveCount(1);
    await expect(remake.getByTestId('cocina-remake-tag')).toHaveText('REHACER');
    await expect(remake).toContainText('Cambio: Sin cebolla');

    // The table stays free and the bill stays among the closed ones.
    await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
    const card = page.getByTestId('closed-checks').locator('.pos-card', { hasText: label });
    await expect(card).toHaveCount(1);
  });
});
