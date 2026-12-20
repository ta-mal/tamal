import { expect, type Locator, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * #1164: after a split, the "Cuentas" bar shows every part whole (Parte 2 was hidden below a 64 px
 * scrolling column) and the order screen's Cobrar charges one part, not the whole table. The mock
 * is shared and never reset: every dish has a name no other run uses and every test sells on a
 * table of its own.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const checks = (page: Page) => page.getByRole('region', { name: 'Cuentas' });
const cobrar = (page: Page) => page.locator('.pos-pay-button');

/** A table of its own with one dish of `price` centavos on its order, on a viewport `width` x `height`. */
async function seat(page: Page, price: number, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const name = unique('Agua');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await menu(page)
    .getByRole('button', { name: new RegExp(name) })
    .click();
}

async function split(page: Page, parts: number): Promise<void> {
  await page.getByRole('button', { name: 'Dividir cuenta' }).click();
  const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
  for (let more = 2; more < parts; more += 1) {
    await sheet.getByRole('button', { name: 'Una parte más' }).click();
  }
  await sheet.getByRole('button', { name: 'Dividir', exact: true }).click();
  await expect(checks(page).getByRole('listitem')).toHaveCount(parts);
}

/** True when `inner` lies wholly inside `outer` (a pixel of rounding allowed). */
async function inside(inner: Locator, outer: Locator): Promise<boolean> {
  const a = await inner.boundingBox();
  const b = await outer.boundingBox();
  if (a === null || b === null) return false;
  return (
    a.x >= b.x - 1 &&
    a.y >= b.y - 1 &&
    a.x + a.width <= b.x + b.width + 1 &&
    a.y + a.height <= b.y + b.height + 1
  );
}

for (const [width, height] of [
  [1280, 800],
  [1024, 768],
] as const) {
  test.describe(`split bar at ${width}x${height} (#1164)`, () => {
    test('both parts and both Imprimir buttons are whole in the bar, and Cobrar is in view', async ({
      page,
    }) => {
      await seat(page, 9250 * 2, width, height);
      await split(page, 2);
      const list = checks(page).getByRole('list');
      const items = checks(page).getByRole('listitem');
      await expect(items.nth(0)).toContainText('Parte 1 de 2');
      await expect(items.nth(1)).toContainText('Parte 2 de 2');
      for (const index of [0, 1]) {
        expect(await inside(items.nth(index), list), `part ${index + 1} is whole`).toBe(true);
        const print = items.nth(index).getByRole('button', { name: 'Imprimir' });
        await expect(print).toBeVisible();
        expect(await inside(print, list), `Imprimir ${index + 1} is whole`).toBe(true);
      }
      expect(await inside(cobrar(page), page.locator('body'))).toBe(true);
      const box = await cobrar(page).boundingBox();
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(height);
    });
  });
}

test.describe('Cobrar after a split charges one part (#1164)', () => {
  test('$35.00 in 3 parts: Cobrar says $11.67 for Parte 1, opens on it, and moves to Parte 2 once it is paid', async ({
    page,
  }) => {
    await seat(page, 3500, 1280, 800);
    await expect(cobrar(page)).toContainText('$35.00');
    await split(page, 3);
    await expect(cobrar(page)).toContainText('$11.67');
    await expect(cobrar(page)).toContainText('Parte 1 de 3');
    await expect(cobrar(page)).not.toContainText('$35.00');
    await cobrar(page).click();
    const sheet = page.getByRole('dialog', { name: 'Cobrar' });
    await expect(sheet).toContainText('Por cobrar $11.67');
    await sheet.getByRole('button', { name: /Exacto/ }).click();
    await expect(sheet).toBeHidden();
    await expect(cobrar(page)).toContainText('Parte 2 de 3');
    await expect(cobrar(page)).toContainText('$11.67');
  });
});
