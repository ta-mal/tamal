import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  openPay,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * TM-1963 (proposed, recommended default, waiter loop r85 "falta-cocina"): Cobrar says, in one
 * amber line and with no extra tap, how many sent dishes the kitchen has not marked Listo.
 * Against the shared mock: the test has its own table and dishes and archives the dishes it made.
 * The count is pinned on fixed clocks by `kitchenWait.missing.test.ts`.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const made: string[] = [];

async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const station = ((await stations.json()) as { items: { id: string; kind: string }[] }).items.find(
    (s) => s.kind === 'kitchen',
  );
  if (first === undefined || station === undefined) throw new Error('The demo menu is missing.');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500, station_id: station.id },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

test.describe('Cobrar says what the kitchen still owes (TM-1963)', () => {
  test.afterEach(async ({ page }) => {
    for (const id of made.splice(0)) {
      await page.request
        .patch(`/v1/menu/items/${id}`, {
          headers: OWNER,
          data: { is_active: false },
          timeout: 5_000,
        })
        .catch(() => undefined);
    }
  });

  test('two dishes sent, one Listo: "Falta 1 platillo por salir de cocina", and Cobrar still charges', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await giveOwnTable(page);
    const [a, b] = [unique('Gringa'), unique('Pastor')];
    for (const dish of [a, b]) await makeDish(page, dish);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);

    await tile(page, label).click();
    const search = menu(page).getByRole('searchbox', { name: 'Buscar en el menú' });
    for (const dish of [a, b]) {
      await search.fill(dish);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    }
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await expect(page.getByText('Todo enviado')).toBeVisible();

    // The bill with both dishes still in the kitchen.
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const line = page.getByTestId('pay-kitchen-missing');
    await expect(line).toHaveText('Faltan 2 platillos por salir de cocina');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Cobrar' })).toHaveCount(0);
    await leaveOrder(page);
    await floorDrawn(page);

    // The cook marks one dish done.
    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(page.getByTestId('cocina')).toBeVisible();
    const ticket = page.getByTestId('cocina-ticket').filter({ hasText: a });
    await ticket
      .getByTestId('cocina-line')
      .filter({ hasText: a })
      .getByRole('button', { name: new RegExp(`^Hecho: 1 ${a}, Mesa`) })
      .click();
    await expect(ticket.getByTestId('cocina-line').filter({ hasText: a })).toHaveAttribute(
      'data-done',
      'true',
    );

    // Cobrar: one amber line, and the charge is not blocked.
    await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
    await floorDrawn(page);
    await tile(page, label).click();
    await expect(page.getByText('Todo enviado')).toBeVisible();
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    await expect(line).toHaveText('Falta 1 platillo por salir de cocina');
    await expect(page.getByRole('button', { name: /^Cobrar \$/ }).last()).toBeEnabled();
  });
});
