import { expect, type Page, test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  lockTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * #1762 (waiter loop r36): a "Listo" on Cocina used to be saved only after its 5 s "Deshacer"
 * (#1425), so a tablet that closed (reload, app killed, battery) within those seconds lost it and
 * the ticket came back on the wall. Now it is written on the tablet at the tap, before the ticket
 * hides; the reload here comes well within a second of the tap.
 */

const DISH = 'Gringa de pastor';
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

/** A ticket of this test's own table on Chuy's Cocina, "Listo" tapped: its label. */
async function listoTapped(page: Page): Promise<string> {
  await page.setViewportSize({ width: 1280, height: 800 });
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await orderOpened(page);
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(DISH);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(DISH) }));
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
  await lockTablet(page);

  await enter(page, 'Chuy', '4444');
  await expect(page.getByTestId('cocina')).toBeVisible();
  const ticket = page.getByTestId('cocina-ticket').filter({ hasText: label });
  await expect(ticket).toHaveCount(1);
  await ticket.getByRole('button', { name: /^Listo/ }).click();
  await expect(ticket).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Deshacer' })).toBeVisible();
  return label;
}

/** The tablet closes and opens again: Chuy's PIN, Cocina read, its tickets of `label`. */
async function reopened(page: Page, label: string) {
  await page.reload();
  await enter(page, 'Chuy', '4444');
  await expect(page.getByTestId('cocina')).toBeVisible();
  // Cocina shows its count only once it read the orders ("Cargando…" before).
  await expect(page.locator('.cocina-count')).toHaveText(/comanda/);
  return page.getByTestId('cocina-ticket').filter({ hasText: label });
}

test('a "Listo" tapped just before the tablet closes stays done', async ({ page }) => {
  test.setTimeout(120_000);
  const label = await listoTapped(page);
  // The tablet closes within the "Deshacer" seconds and opens again.
  await expect(await reopened(page, label)).toHaveCount(0, { timeout: 15_000 });
});

test('a "Listo" taken back with "Deshacer" stays on Cocina after a close', async ({ page }) => {
  test.setTimeout(120_000);
  const label = await listoTapped(page);
  await page.getByRole('button', { name: 'Deshacer' }).click();
  const ticket = page.getByTestId('cocina-ticket').filter({ hasText: label });
  await expect(ticket).toHaveCount(1);
  // Closed right after: the recall was written on the tablet too.
  await expect(await reopened(page, label)).toHaveCount(1);
});
