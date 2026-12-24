import { expect, type Page, test } from '@playwright/test';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  lockTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-1441: a cook signs in with their own PIN (Chuy, kitchen role) and lands on Cocina with no
 * tap, seeing no table, no cash and no order. Against the mock API; the sale is kept on the
 * tablet, so the test needs nothing from the server but the people and the menu.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const SIZES = [
  { name: '1280x800', viewport: { width: 1280, height: 800 } },
  { name: '390x844', viewport: { width: 390, height: 844 } },
];

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
}

/** Beto sends one dish at a table of its own, then the tablet is locked. */
async function waiterSends(page: Page, dish: string, label: string): Promise<void> {
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await orderOpened(page);
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
  await lockTablet(page);
}

test.describe('A cook signs in to Cocina (TM-1441)', () => {
  for (const size of SIZES) {
    test(`${size.name}: own PIN, lands on Cocina, sees no sale place, clears a ticket`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      // The waiter sends at a tablet's size; the cook's screen is checked at `size`.
      await page.setViewportSize({ width: 1280, height: 800 });
      const label = await giveOwnTable(page);
      const dish = unique('Pozole');
      await makeDish(page, dish);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await waiterSends(page, dish, label);

      await page.setViewportSize(size.viewport);
      await enter(page, 'Chuy', '4444');
      // No tap: Cocina is the screen after the PIN.
      await expect(page.getByTestId('cocina')).toBeVisible();
      const ticket = page.getByTestId('cocina-ticket').filter({ hasText: dish });
      await expect(ticket).toHaveCount(1);
      // Nothing a cook does not need: no tables, no cash, no shift, no printers.
      const places = navigation(page);
      for (const name of ['Mesas', 'Caja', 'Mi turno', 'Impresoras']) {
        await expect(places.getByRole('button', { name, exact: true })).toHaveCount(0);
      }
      await expect(page.getByRole('region', { name: 'Mesas', exact: true })).toHaveCount(0);

      await ticket.getByRole('button', { name: /^Listo/ }).click();
      await expect(ticket).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
        timeout: 15_000,
      });
    });
  }
});
