import { expect, type Page, test } from './base';
import { serverClockFollows } from './server-clock-follows';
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
 * #1896 (proposed, recommended default, waiter loop r67): a Rehacer that replaces a dish the cook
 * has not finished keeps the age and the place of the dish it replaces. Three tickets, the oldest
 * replaced through Rehacer: Cocina lists its REHACER first, "hace 7 min", not "ahora" and last.
 * The tablet's clock is faked (`page.clock`) so the wait is exact; the mock's menu is shared, so
 * each dish is made here and archived when the test ends.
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
    data: { name, category_id: first.id, price: 6500, station_id: station.id },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const ticketsOf = (page: Page, dish: string) =>
  page.getByTestId('cocina-ticket').filter({ hasText: dish });

async function sendDish(page: Page, dish: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
}

async function openCocina(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  await expect(page.getByTestId('cocina')).toBeVisible();
  await expect(page.getByTestId('cocina-listas-chip')).toBeVisible();
}

test.describe('a REHACER that replaces an open ticket keeps its age (#1896)', () => {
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

  test('the oldest of three tickets, replaced, stays first and reads its real wait', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.clock.install();
    const fastForward = await serverClockFollows(page);
    const label = await giveOwnTable(page);
    const [oldest, middle, newest] = [unique('Gringa'), unique('Taco'), unique('Quesa')];
    for (const dish of [oldest, middle, newest]) await makeDish(page, dish);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);
    await tile(page, label).click();
    for (const dish of [oldest, middle, newest]) {
      await sendDish(page, dish);
      await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
    }
    await leaveOrder(page);
    await floorDrawn(page);

    // The guest of the oldest dish has waited 7 minutes (Cocina does not idle-lock).
    await openCocina(page);
    for (const dish of [oldest, middle, newest]) await expect(ticketsOf(page, dish)).toHaveCount(1);
    await fastForward(7 * 60_000);
    await expect(ticketsOf(page, oldest).locator('.cocina-age')).toHaveText(/hace [78] min/);

    // Don Chuy changes his mind: Rehacer, "Sin cebolla", Enviar a cocina.
    await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
    if (await page.getByRole('heading', { name: '¿Quién eres?' }).isVisible()) {
      await enter(page, 'Beto', '2222');
    }
    await floorDrawn(page);
    await tile(page, label).click();
    await page.getByRole('button', { name: new RegExp(`^1 ${oldest} `) }).click();
    await page.getByRole('button', { name: `Rehacer ${oldest}`, exact: true }).click();
    const sheet = page.getByRole('dialog', { name: `Rehacer ${oldest}` });
    await sheet.getByRole('button', { name: 'Sin cebolla', exact: true }).click();
    await sheet.getByRole('button', { name: 'Enviar a cocina' }).click();
    await expect(sheet).toHaveCount(0);

    // Cocina: the REHACER keeps the dish's wait and its place, first of the three, still REHACER.
    await openCocina(page);
    const rehacer = ticketsOf(page, oldest);
    await expect(rehacer).toHaveCount(1);
    await expect(rehacer.getByTestId('cocina-remake-tag')).toHaveText('REHACER');
    await expect(rehacer.getByTestId('cocina-remake-replaces')).toHaveText('REEMPLAZA al anterior');
    await expect(rehacer.locator('.cocina-age')).toHaveText(/hace [78] min/);
    const mine = page.getByTestId('cocina-ticket').filter({
      hasText: new RegExp(`${oldest}|${middle}|${newest}`),
    });
    await expect(mine).toHaveCount(3);
    await expect(mine.first()).toContainText(oldest);
    await expect(mine.last()).toContainText(newest);
  });
});
