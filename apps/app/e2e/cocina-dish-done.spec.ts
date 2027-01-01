import type { Locator } from '@playwright/test';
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
 * #1712 (proposed, recommended default "listo-por-platillo", waiter loop r28): the cook marks each
 * dish of a Cocina ticket done with one tap (one more takes it back), the waiter's tile says
 * "2 de 3 listos", the last dish sends the ticket to Listas, and one dish goes back from Listas in
 * 2 taps. Against the shared mock: the test has its own table, keeps its sales on the tablet and
 * archives the dishes it made. The rules are pinned on fixed clocks by `kitchenDishDone.test.ts`
 * and `kitchenWait.dishDone.test.ts`.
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
const readyChip = (page: Page, label: string) =>
  page.getByRole('button', { name: `Mesa ${label}, Lista para servir. Toca cuando la sirvas.` });
const ticketOf = (page: Page, dish: string) =>
  page.getByTestId('cocina-ticket').filter({ hasText: dish });
const lineOf = (ticket: Locator, dish: string) =>
  ticket.getByTestId('cocina-line').filter({ hasText: dish });

async function openCocina(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  await expect(page.getByTestId('cocina')).toBeVisible();
  await expect(page.getByTestId('cocina-listas-chip')).toBeVisible();
}

async function openMesas(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
  await floorDrawn(page);
}

test.describe('Cocina: one dish done at a time (#1712)', () => {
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

  test('two of three dishes done in 2 taps, the tile counts them, the last one clears the ticket, one dish comes back from Listas', async ({
    page,
  }) => {
    test.setTimeout(170_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await giveOwnTable(page);
    const [a, b, c] = [unique('Gringa'), unique('Pastor'), unique('Volcan')];
    for (const dish of [a, b, c]) await makeDish(page, dish);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);

    // The waiter sends the three dishes from the table.
    await tile(page, label).click();
    const search = menu(page).getByRole('searchbox', { name: 'Buscar en el menú' });
    for (const dish of [a, b, c]) {
      await search.fill(dish);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
    }
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await leaveOrder(page);
    await floorDrawn(page);

    // The cook marks two dishes done: one tap each, the ticket stays with the third.
    await openCocina(page);
    const ticket = ticketOf(page, a);
    await expect(ticket).toHaveCount(1);
    await expect(ticket.getByTestId('cocina-line')).toHaveCount(3);
    let taps = 0;
    for (const dish of [a, b]) {
      const line = lineOf(ticket, dish);
      await expect(line).toHaveAttribute('data-done', 'false');
      const button = line.getByRole('button', { name: new RegExp(`^Hecho: 1 ${dish}, Mesa`) });
      const box = await button.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
      await button.click();
      taps += 1;
      await expect(line).toHaveAttribute('data-done', 'true');
    }
    expect(taps).toBe(2);
    await expect(ticket.getByRole('button', { name: /^Listo/ })).toHaveText(
      'Listo lo que falta (1)',
    );
    // Deshacer on a done dish: one tap takes it back, one more marks it again.
    const second = lineOf(ticket, b);
    await second.getByRole('button', { name: new RegExp(`^Deshacer: 1 ${b}, Mesa`) }).click();
    await expect(second).toHaveAttribute('data-done', 'false');
    await expect(ticket.getByRole('button', { name: /^Listo/ })).toHaveText(
      'Listo lo que falta (2)',
    );
    await second.getByRole('button', { name: new RegExp(`^Hecho: 1 ${b}, Mesa`) }).click();
    await expect(second).toHaveAttribute('data-done', 'true');

    // The waiter's tile: "2 de 3 listos", no "Lista para servir" yet.
    await openMesas(page);
    await expect(tile(page, label).getByTestId('tile-kitchen-partial')).toContainText(
      '2 de 3 listos',
    );
    await expect(readyChip(page, label)).toHaveCount(0);
    // The last dish: one tap clears the ticket like "Listo", with its 5 s "Deshacer".
    await openCocina(page);
    await expect(lineOf(ticket, b)).toHaveAttribute('data-done', 'true');
    await lineOf(ticket, c)
      .getByRole('button', { name: new RegExp(`^Hecho: 1 ${c}, Mesa`) })
      .click();
    await expect(ticketOf(page, a)).toHaveCount(0);
    // Cocina's own toast; TM-2108's ready line on the same page says "Mesa X lista" too.
    await expect(page.getByTestId('cocina').getByText(`Mesa ${label} lista`)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
      timeout: 15_000,
    });
    await openMesas(page);
    await expect(readyChip(page, label)).toBeVisible();

    // One dish back from Listas: 2 taps; the other two stay done.
    await openCocina(page);
    await expect(ticketOf(page, a)).toHaveCount(0);
    await page.getByTestId('cocina-listas-chip').click();
    const row = page.getByTestId('cocina-listas-row').filter({ hasText: a });
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId('cocina-listas-dish')).toHaveCount(3);
    await row.getByRole('button', { name: `Volver a cocina solo 1 ${c}: Mesa ${label}` }).click();
    await expect(page.getByTestId('cocina-recalled')).toHaveText(
      `Mesa ${label}: 1 ${c} vuelve a cocina.`,
    );
    await expect(ticketOf(page, a)).toHaveCount(1);
    await expect(lineOf(ticket, a)).toHaveAttribute('data-done', 'true');
    await expect(lineOf(ticket, b)).toHaveAttribute('data-done', 'true');
    await expect(lineOf(ticket, c)).toHaveAttribute('data-done', 'false');

    await openMesas(page);
    await expect(tile(page, label).getByTestId('tile-kitchen-partial')).toContainText(
      '2 de 3 listos',
    );

    // Still so after a reload: every tap is saved on the tablet.
    await page.reload();
    await enter(page, 'Beto', '2222');
    await openCocina(page);
    await expect(lineOf(ticketOf(page, a), b)).toHaveAttribute('data-done', 'true');
    await expect(lineOf(ticketOf(page, a), c)).toHaveAttribute('data-done', 'false');
  });

  test('the whole ticket back from Listas brings back the dishes done one by one', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await giveOwnTable(page);
    const [a, b] = [unique('Sope'), unique('Huarache')];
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
    await leaveOrder(page);
    await floorDrawn(page);

    await openCocina(page);
    const ticket = ticketOf(page, a);
    await expect(ticket).toHaveCount(1);
    await lineOf(ticket, a)
      .getByRole('button', { name: new RegExp(`^Hecho: 1 ${a}, Mesa`) })
      .click();
    await expect(lineOf(ticket, a)).toHaveAttribute('data-done', 'true');
    const rest = ticket.getByRole('button', { name: /^Listo/ });
    await expect(rest).toHaveText('Listo lo que falta (1)');
    await rest.click();
    await expect(ticketOf(page, a)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
      timeout: 15_000,
    });

    await page.getByTestId('cocina-listas-chip').click();
    const row = page.getByTestId('cocina-listas-row').filter({ hasText: a });
    await expect(row).toHaveCount(1);
    await row.getByRole('button', { name: `Volver a cocina: Mesa ${label}` }).click();
    await expect(page.getByTestId('cocina-recalled')).toHaveText(`Mesa ${label}: vuelve a cocina.`);
    await expect(ticketOf(page, a)).toHaveCount(1);
    await expect(lineOf(ticket, a)).toHaveAttribute('data-done', 'false');
    await expect(lineOf(ticket, b)).toHaveAttribute('data-done', 'false');
    await expect(ticket.getByRole('button', { name: /^Listo/ })).toHaveText('Listo');
  });
});
