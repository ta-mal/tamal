import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { enter, floorDrawn, keepSalesOnTablet, leaveOrder, pairByLink, tapDish } from './helpers';

/**
 * The POS floor (#164), against the mock API: tables by area with their state, read from the
 * database on the tablet, and a table's order card. The demo has open order B-0017 on table 4.
 */

async function openFloor(page: Page): Promise<void> {
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
  await floorDrawn(page);
}

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });

test.describe('the floor on the tablet (#164)', () => {
  test('shows the areas, their tables and the state of each', async ({ page }) => {
    await openFloor(page);
    const areas = page.getByRole('group', { name: 'Áreas' });
    await expect(areas.getByRole('button', { name: /^Salón/ })).toBeVisible();
    await expect(areas.getByRole('button', { name: /^Terraza/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Salón', level: 3 })).toBeVisible();
    await expect(table(page, 'T1')).toContainText('Libre');
    await expect(table(page, '4')).not.toContainText('Libre');
    await expect(table(page, '4')).toContainText('$600.00');
  });

  test('filters by area', async ({ page }) => {
    await openFloor(page);
    await page
      .getByRole('group', { name: 'Áreas' })
      .getByRole('button', { name: /^Terraza/ })
      .click();
    await expect(table(page, 'T1')).toBeVisible();
    await expect(table(page, '4')).toHaveCount(0);
  });

  test('a taken table opens straight on its order, a free one on its menu (#1166, #1134)', async ({
    page,
  }) => {
    await openFloor(page);
    // One tap, no preview sheet: the tile already says what the sheet did.
    await table(page, '4').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Mesa 4' })).toBeVisible();
    await leaveOrder(page);

    await table(page, 'T1').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Mesa T1' })).toBeVisible();
    await expect(page.getByRole('group', { name: '¿Cuántas personas?' })).toBeVisible();
  });

  test('the card of a split order with no table says which part Cobrar charges (#1169)', async ({
    page,
  }) => {
    const OWNER = { Authorization: 'Bearer mock-owner' };
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
    if (first === undefined) throw new Error('The demo menu has no categories.');
    const name = `Agua ${Math.random().toString(36).slice(2, 7)}`;
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: first.id, price: 20000 },
    });
    expect(made.ok()).toBe(true);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
    const folio = (await page.locator('.pos-folio').first().textContent()) ?? '';
    expect(folio).not.toBe('');
    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    await page
      .getByRole('dialog', { name: 'Dividir cuenta' })
      .getByRole('button', { name: '2 partes' })
      .click();
    await expect(page.getByRole('region', { name: 'Cuentas' }).getByRole('listitem')).toHaveCount(
      2,
    );
    await leaveOrder(page);

    // The whole order is $200.00; the button names the first part, not the table's total.
    // Other tests' takeouts may fold this card away (#1300): open them all.
    const card = page
      .getByRole('region', { name: 'Sin mesa' })
      .locator('[data-order-id]', { has: page.locator('.pos-folio', { hasText: folio }) });
    await card.waitFor({ state: 'attached' });
    if (!(await card.isVisible())) await page.getByRole('button', { name: /^Ver todos/ }).click();
    await card.click();
    await expect(page.getByRole('dialog').getByRole('button', { name: /^Cobrar/ })).toHaveText(
      'Cobrar $100.00 · Parte 1 de 2',
    );
  });

  test('is the same with no network after a restart', async ({ page }) => {
    await openFloor(page);
    await expect(table(page, '4')).toContainText('$600.00');
    await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 15_000 });
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await enter(page, 'Ana', '3333');
    await floorDrawn(page);
    await expect(table(page, '4')).toContainText('$600.00');
    await expect(table(page, 'T1')).toContainText('Libre');
    await table(page, '4').click();
    await expect(page.getByRole('heading', { name: 'Mesa 4' })).toBeVisible();
  });

  test('has nothing for a screen-reader audit to flag, on a taken table’s order', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openFloor(page);
    await table(page, '4').click();
    await expect(page.getByRole('heading', { name: 'Mesa 4' })).toBeVisible();
    const found = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    expect(found.violations).toEqual([]);
  });
});
