import { expect, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';
import { navigation, signInDemo } from './shell-helpers';

/**
 * #158, "a new item appears on a paired POS after the next sync": a dish made in the manager's
 * menu editor shows up on a tablet that was already paired and open, with no restart. Two
 * browser contexts, so the tablet's local database and the manager's session stay apart. The
 * dish name is unique per run: the mock is shared by every browser's tests.
 */
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

test('a dish made in the menu editor reaches an open tablet on its next sync', async ({
  page,
  browser,
  baseURL,
}) => {
  const name = unique('Torta de sync');
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  // The tiles only: an empty search also offers "Agregar «…» fuera de menú" (#1930).
  const dish = menu.locator('.pos-items').getByRole('button', { name: new RegExp(name) });
  await expect(dish).toHaveCount(0);

  const manager = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1180, height: 820 },
  });
  try {
    const mp = await manager.newPage();
    await signInDemo(mp, 'gerente');
    await navigation(mp).getByRole('button', { name: 'Menú' }).click();
    // The form's category list comes with the list: opened before it, the select has only
    // "new category" at index 1 and the dish is never made.
    await expect(mp.getByRole('list', { name: 'Platillos del menú' })).toBeVisible();
    await mp.getByRole('button', { name: /Nuevo platillo/ }).click();
    await mp.getByLabel('Nombre', { exact: true }).fill(name);
    await mp.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
    await mp.getByLabel('Precio con IVA').fill('64.00');
    await mp.getByRole('button', { name: 'Crear platillo' }).click();
    await expect(mp.locator('p[role="status"]')).toContainText(`“${name}” quedó en el menú.`);
  } finally {
    await manager.close();
  }

  // The tablet pulls every few seconds: no reload, no new pairing.
  await expect(dish).toBeVisible({ timeout: 30_000 });
  await expect(dish).toContainText('$64.00');
});
