import { expect, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';
import { navigation, signInDemo } from './shell-helpers';

/**
 * TM-1934 (waiter loop r79): Laura, a manager, puts Bebidas first for the night from Menú >
 * Categorías, and an open tablet shows Bebidas as its first tab with its next sync. Two browser
 * contexts, so the tablet's database and the manager's session stay apart. The mock is shared:
 * the order the test found is put back at the end, whatever happens.
 */
const MANAGER = { Authorization: 'Bearer mock-manager' };

interface Category {
  id: string;
  name: string;
  sort_order?: number;
  is_active?: boolean;
  version: number;
}

test('a manager puts Bebidas first and a tablet shows it as its first tab', async ({
  page,
  browser,
  baseURL,
  request,
}) => {
  const listed = await request.get('/v1/menu/categories?limit=200&include_inactive=true', {
    headers: MANAGER,
  });
  const before = ((await listed.json()) as { items: Category[] }).items;
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  // "Lo más pedido" (when there is one) is automatic and first; the tabs after it are the categories.
  const firstCategory = menu
    .getByRole('group', { name: 'Categorías', exact: true })
    .locator('button.pos-chip:not([data-tab="top"])')
    .first();
  await expect(firstCategory).toBeVisible();
  await expect(firstCategory).not.toContainText('Bebidas');

  const manager = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1180, height: 820 },
  });
  try {
    const mp = await manager.newPage();
    await signInDemo(mp, 'gerente');
    await navigation(mp).getByRole('button', { name: 'Menú' }).click();
    await mp.getByRole('button', { name: 'Categorías', exact: true }).click();
    const rows = mp.getByRole('list', { name: 'Categorías del menú' });
    await expect(rows).toBeVisible();
    await expect(mp.getByText('Así salen en la tablet, de izquierda a derecha.')).toBeVisible();
    // A category with dishes on sale is not hidden: the button waits and says why.
    await expect(mp.getByRole('button', { name: 'Ocultar Tacos' })).toBeDisabled();
    await expect(rows.getByText(/Tiene platillos a la venta/).first()).toBeVisible();

    // Menú, Categorías, Poner primero: three taps.
    await mp.getByRole('button', { name: 'Poner Bebidas primero' }).click();
    await expect(mp.locator('div[aria-live="polite"] p').first()).toContainText(
      '“Bebidas” va primero.',
    );
    await expect(rows.getByRole('listitem').first()).toContainText('Bebidas');

    // The tablet pulls every few seconds: no reload, no new pairing.
    await expect(firstCategory).toContainText('Bebidas', { timeout: 30_000 });
  } finally {
    await manager.close();
    for (const c of before) {
      await request.patch(`/v1/menu/categories/${c.id}`, {
        headers: MANAGER,
        data: { sort_order: c.sort_order ?? 0, is_active: c.is_active ?? true, name: c.name },
      });
    }
  }
});
