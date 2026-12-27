import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1597 "Rehacer": on a sent dish, three taps (Rehacer, a quick note, "Enviar a cocina") send it
 * to the kitchen again, marked REHACER, with no PIN and the bill unchanged. Against the mock API
 * with a tablet of its own and its own table and dish; a browser with no printer set up prints
 * nothing, so no print dialog can open.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 8500 },
  });
  expect(made.ok()).toBe(true);
}

/** A tablet of its own with a table and a dish only this test has, the dish sent. */
async function sentDish(page: Page): Promise<string> {
  const label = await giveOwnTable(page);
  const dish = unique('Gringa');
  await makeDish(page, dish);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
  // On a phone the ticket is a bar until it is opened: the sent mark shows once it is.
  const bar = page.locator('.pos-ticket-bar');
  if (await bar.isVisible()) await bar.click();
  await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
  return dish;
}

test.describe('Rehacer (#1597)', () => {
  test('three taps send the sent dish again, marked REHACER, the bill unchanged', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const dish = await sentDish(page);
    const total = page.getByTestId('order-total');
    await expect(total).toHaveText('$85.00');

    let taps = 0;
    const tap = async (target: Locator) => {
      await expect(target).toBeVisible();
      await expect(target).toBeEnabled();
      taps += 1;
      await target.click();
    };

    await tap(page.getByRole('button', { name: `Rehacer ${dish}`, exact: true }));
    const sheet = page.getByRole('dialog', { name: `Rehacer ${dish}` });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText('Se manda otra vez a cocina. El precio no cambia.');
    const chip = sheet.getByRole('button', { name: 'Sin cebolla', exact: true });
    await tap(chip);
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await tap(sheet.getByRole('button', { name: 'Enviar a cocina' }));
    await expect(sheet).toHaveCount(0);
    expect(taps).toBe(3);

    await expect(
      page.getByRole('status').filter({ hasText: 'Rehacer enviado a cocina.' }),
    ).toHaveCount(1);
    // The bill is the same: one dish at $85.00, not two.
    await expect(total).toHaveText('$85.00');

    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(page.getByTestId('cocina')).toBeVisible();
    const remake = page
      .getByTestId('cocina-ticket')
      .filter({ hasText: dish })
      .filter({ has: page.getByTestId('cocina-remake-tag') });
    await expect(remake).toHaveCount(1);
    await expect(remake.getByTestId('cocina-remake-tag')).toHaveText('REHACER');
    await expect(remake).toContainText('Cambio: Sin cebolla');
    // #1673: the dish's first ticket was still open, so the REHACER replaced it: one ticket.
    await expect(remake.getByTestId('cocina-remake-replaces')).toHaveText('REEMPLAZA al anterior');
    await expect(page.getByTestId('cocina-ticket').filter({ hasText: dish })).toHaveCount(1);
  });

  test('a sent dish shows three buttons that fit a phone row', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const dish = await sentDish(page);
    const rehacer = page.getByRole('button', { name: `Rehacer ${dish}`, exact: true });
    await expect(rehacer).toBeVisible();
    const row = page.locator('.pos-tline.is-sent .is-sent-actions');
    const rowBox = await row.boundingBox();
    for (const name of [`Rehacer ${dish}`, `Descuento en ${dish}`, `Anular ${dish}`]) {
      const box = await page.getByRole('button', { name, exact: true }).boundingBox();
      expect(box).not.toBeNull();
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
    // One row: all three share the same top, nothing wrapped under the others.
    const tops = await row
      .getByRole('button')
      .evaluateAll((buttons) => buttons.map((b) => Math.round(b.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBe(1);
    expect(rowBox?.width ?? 0).toBeLessThanOrEqual(390);
  });
});
