import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  keptSalesSettled,
  leaveOrder,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1762: "Lista para servir" on a table's tile is saved after its 5 s "Deshacer" (#1543: `served`
 * has no fact that undoes it), so a tablet that closed within those seconds lost the tap and the
 * chip came back. Now the tap is written down in the tablet's database before the chip goes, and
 * saved when the tablet opens again (once 8 s old). The reload here comes well within a second of the tap. What
 * this tablet sells stays on it (`keepSalesOnTablet`): the tap must survive on the tablet itself.
 */

const DISH = 'Gringa de pastor';
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const chip = (page: Page, label: string) =>
  page.getByRole('button', { name: `Mesa ${label}, Lista para servir. Toca cuando la sirvas.` });

test('a "Lista para servir" tapped just before the tablet closes stays served', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await tile(page, label).click();
  await orderOpened(page);
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(DISH);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(DISH) }));
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
  await leaveOrder(page);
  await floorDrawn(page);

  // The kitchen's "Listo" (Beto cooks too), then back on Mesas the chip shows.
  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  const ticket = page.getByTestId('cocina-ticket').filter({ hasText: label });
  await ticket.getByRole('button', { name: /^Listo/ }).click();
  await expect(ticket).toHaveCount(0);
  await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
  await floorDrawn(page);
  await expect(chip(page, label)).toBeVisible();

  await chip(page, label).click();
  await expect(chip(page, label)).toHaveCount(0);
  await expect(
    page.getByTestId('floor-toast').getByRole('button', { name: 'Deshacer' }),
  ).toBeVisible();

  // The tablet closes within the "Deshacer" seconds and opens again.
  await page.reload();
  await enter(page, 'Beto', '2222');
  await floorDrawn(page);
  await keptSalesSettled(page);
  // The tile is back to its time open, with no "Lista para servir".
  await expect(tile(page, label)).toContainText(/\d+ min/);
  await expect(tile(page, label).getByTestId('tile-kitchen-wait')).toHaveCount(0);
  await expect(chip(page, label)).toHaveCount(0);
});
