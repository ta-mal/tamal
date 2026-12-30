import { expect, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * TM-1930: the order screen's search forgives a plural. "quesadillas" finds the demo menu's
 * "Quesadilla de flor de calabaza", and a dish truly off the menu still says "No encontré".
 * It only reads the shared mock's menu and adds nothing to it.
 */

test('searching "quesadillas" finds the quesadilla; a dish not on the menu finds nothing', async ({
  page,
}) => {
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();

  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  const box = menu.getByRole('searchbox', { name: 'Buscar en el menú' });

  await box.fill('quesadillas');
  await expect(menu.getByRole('button', { name: /Quesadilla de flor de calabaza/ })).toBeVisible();

  await box.fill('flor quesadilla');
  await expect(menu.getByRole('button', { name: /Quesadilla de flor de calabaza/ })).toBeVisible();

  // TM-2090: a joined spelling, one slip and an option word find their dish.
  await box.fill('cocacola');
  await expect(menu.getByRole('button', { name: /^Coca-Cola \$/ })).toBeVisible();

  await box.fill('quesadila');
  await expect(menu.getByRole('button', { name: /Quesadilla de flor de calabaza/ })).toBeVisible();

  await box.fill('horchata chica');
  await expect(menu.getByRole('button', { name: /Agua de horchata/ })).toBeVisible();

  await box.fill('hamburguesas');
  await expect(menu.getByText('No encontré “hamburguesas”')).toBeVisible();
});
