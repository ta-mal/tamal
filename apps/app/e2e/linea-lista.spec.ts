import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1916 (proposed, recommended default, waiter loop r73): Cocina marks 1 of 3 sent dishes done,
 * and the order screen says "Listo para llevar" on that line only; the others keep their grey
 * "Enviado". Its own table and dishes on the shared mock; the dishes are archived after.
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
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const sentLine = (page: Page, dish: string) =>
  ticket(page).locator('.pos-tline.is-sent', { hasText: dish });

test.afterEach(async ({ page }) => {
  for (const id of made.splice(0)) {
    await page.request
      .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_active: false }, timeout: 5_000 })
      .catch(() => undefined);
  }
});

test('Cocina marks 1 of 3 ready: only that line says "Listo para llevar" (#1916)', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1024, height: 768 });
  const label = await giveOwnTable(page);
  const [a, b, c] = [
    unique('Quesadilla queso'),
    unique('Quesadilla flor'),
    unique('Quesadilla hongo'),
  ];
  for (const dish of [a, b, c]) await makeDish(page, dish);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await floorDrawn(page);

  await tile(page, label).click();
  const search = menu(page).getByRole('searchbox', { name: 'Buscar en el menú' });
  for (const dish of [a, b, c]) {
    await search.fill(dish);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  }
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
  // Nothing is ready yet: every sent line reads only "Enviado".
  await expect(ticket(page).getByTestId('line-ready')).toHaveCount(0);
  await leaveOrder(page);
  await floorDrawn(page);

  // The cook taps one dish done.
  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  const cocina = page.getByTestId('cocina-ticket').filter({ hasText: c });
  await cocina.getByRole('button', { name: new RegExp(`^Hecho: 1 ${c}, Mesa`) }).click();
  await expect(cocina.getByTestId('cocina-line').filter({ hasText: c })).toHaveAttribute(
    'data-done',
    'true',
  );

  // The waiter opens the table: the ready dish says so, the other two do not.
  await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
  await floorDrawn(page);
  await expect(tile(page, label).getByTestId('tile-kitchen-partial')).toContainText(
    '1 de 3 listos',
  );
  await tile(page, label).click();
  await expect(ticket(page).getByTestId('line-ready')).toHaveCount(1);
  await expect(sentLine(page, c).getByTestId('line-ready')).toHaveText('Listo para llevar');
  await expect(sentLine(page, a).getByTestId('line-ready')).toHaveCount(0);
  await expect(sentLine(page, b).getByTestId('line-ready')).toHaveCount(0);
  await expect(sentLine(page, a)).toContainText('Enviado');
});
