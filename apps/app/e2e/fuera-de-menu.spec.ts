import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  pairByLink,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1930 (proposed, recommended default "platillo-libre", waiter loop r78): a guest asks for a dish
 * the menu does not have. The search finds nothing, one tap on "Agregar «…» fuera de menú" opens a
 * small sheet with what was typed as the name, the waiter types the price and taps "Agregar": the
 * order shows the line marked "Fuera de menú", and Cocina shows it too. Against the shared mock:
 * the test has its own table, keeps its sales on the tablet and clears its Cocina ticket. The mock's
 * demo catalog holds the hidden "Fuera de menú" item.
 */

// Not "quesadillas de flor": since #1933 the plural search finds the demo's "Quesadilla de flor de
// calabaza" for it. No dish of the demo, nor one another test makes, has a word "oaxaqueña".
const DISH = 'tlayuda oaxaqueña';

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

test.describe('a dish not on the menu (#1930)', () => {
  test('is rung from an empty search in two taps and the price, and Cocina sees it', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await giveOwnTable(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);

    await tile(page, label).click();
    const search = menu(page).getByRole('searchbox', { name: 'Buscar en el menú' });
    await search.fill(DISH);
    // Nothing found, and the hidden item is no result.
    await expect(menu(page).getByTestId('dish-info-open')).toHaveCount(0);
    const offer = menu(page).getByRole('button', {
      name: `Agregar «${DISH}» fuera de menú`,
    });
    await offer.click();

    const sheet = page.getByRole('dialog');
    await expect(sheet.getByLabel('Nombre del platillo')).toHaveValue(DISH);
    const price = sheet.getByLabel('Precio', { exact: true });
    await expect(price).toBeFocused();
    await expect(price).toHaveAttribute('inputmode', 'decimal');
    await price.fill('95');
    await sheet.getByRole('button', { name: /^Agregar/ }).click();
    await expect(sheet).toHaveCount(0);

    // The order shows the line, its marker and its price.
    const line = page.locator('.pos-tline').filter({ hasText: DISH });
    await expect(line).toHaveCount(1);
    await expect(line.getByTestId('line-off-menu')).toHaveText('Fuera de menú');
    await expect(line).toContainText('$95.00');

    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await leaveOrder(page);
    await floorDrawn(page);

    // Cocina has it, marked.
    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(page.getByTestId('cocina')).toBeVisible();
    const ticket = page.getByTestId('cocina-ticket').filter({ hasText: DISH });
    await expect(ticket).toHaveCount(1);
    await expect(ticket.getByTestId('cocina-off-menu')).toHaveText('Fuera de menú');

    // Clean up: the cook finishes it, so no later test finds this ticket.
    await ticket.getByRole('button', { name: /^Listo:/ }).click();
    await expect(page.getByTestId('cocina-ticket').filter({ hasText: DISH })).toHaveCount(0, {
      timeout: 15_000,
    });
  });
});
