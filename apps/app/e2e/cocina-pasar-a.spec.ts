import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  openOrder,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1811 (approved by ERMO 2026-12-27, waiter loop r47, "pasar-a-estacion"): a drink whose menu
 * slip says Cocina reaches the kitchen screen. The cook long-presses it, taps "Barra" (2 taps): it
 * leaves Cocina and shows on Barra tagged "Pasó de Cocina"; "Deshacer" brings it back; the waiter's
 * order reads "· En Barra". Against the shared mock: the test makes its own drink (at Cocina, the
 * wrong slip) and archives it after, has its own table and keeps its sales on the tablet. The rules
 * are pinned by `kitchenMoves.vectors.test.ts` and `orderStore.kitchenMove.test.ts`.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const made: string[] = [];

/** A drink set, by mistake, to sell out of the kitchen station. */
async function makeDrinkAtCocina(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const cocina = ((await stations.json()) as { items: { id: string; kind: string }[] }).items.find(
    (s) => s.kind === 'kitchen',
  );
  if (first === undefined || cocina === undefined) throw new Error('The demo menu is missing.');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 4500, station_id: cocina.id },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const ticketOf = (page: Page, dish: string) =>
  page.getByTestId('cocina-ticket').filter({ hasText: dish });
const dishButton = (ticket: Locator, dish: string) =>
  ticket.getByRole('button', { name: new RegExp(`^Hecho: 1 ${dish}, Mesa`) });

/** The waiter's " · En Barra" takes room on screen (on a phone, in the order's sheet). */
async function expectReadable(page: Page): Promise<void> {
  const tag = page.getByTestId('moved-to');
  if (!(await tag.isVisible())) await openOrder(page);
  await expect.poll(async () => (await tag.boundingBox())?.width ?? 0).toBeGreaterThan(40);
  const mark = page.locator('.pos-sent-mark', { has: tag });
  await expect.poll(async () => (await mark.boundingBox())?.width ?? 0).toBeGreaterThan(40);
}

async function station(page: Page, name: 'Cocina' | 'Barra'): Promise<void> {
  // The chip's name carries its ticket count ("Cocina 3", TM-2148) and may say a note is new.
  const chip = page
    .locator('.cocina-stations')
    .getByRole('button', { name: new RegExp(`^${name}( \\d+)?(: hay una nota nueva)?$`) });
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
}

async function openCocina(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  await expect(page.getByTestId('cocina')).toBeVisible();
  await expect(page.getByTestId('cocina-listas-chip')).toBeVisible();
}

test.describe('Cocina: "Pasar a…" another station (#1811)', () => {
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

  test('a drink on Cocina goes to Barra in 2 taps, Deshacer brings it back, the waiter sees "En Barra"', async ({
    page,
  }) => {
    test.setTimeout(170_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await giveOwnTable(page);
    const drink = unique('Cerveza');
    await makeDrinkAtCocina(page, drink);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);

    // The waiter sends the drink: its slip says Cocina.
    await tile(page, label).click();
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(drink);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(drink) }));
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
    await leaveOrder(page);
    await floorDrawn(page);

    // Cocina has it. A long press opens "Pasar a…"; letting go marks nothing done.
    await openCocina(page);
    await station(page, 'Cocina');
    const atCocina = ticketOf(page, drink);
    await expect(atCocina).toHaveCount(1);
    const press = dishButton(atCocina, drink);
    await press.hover();
    await page.mouse.down();
    const row = page.getByRole('group', { name: `Pasar a otra estación: 1 ${drink}` });
    await expect(row).toBeVisible();
    await page.mouse.up();
    await expect(atCocina.getByTestId('cocina-line')).toHaveAttribute('data-done', 'false');
    const toBarra = row.getByRole('button', { name: `Pasar 1 ${drink} a Barra` });
    expect((await toBarra.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48);
    await toBarra.click();
    const toast = page.getByTestId('cocina-moved');
    await expect(toast).toContainText(`${drink} pasó a Barra.`);
    await expect(ticketOf(page, drink)).toHaveCount(0);

    // Deshacer: back on Cocina.
    await toast.getByRole('button', { name: 'Deshacer' }).click();
    await expect(toast).toHaveCount(0);
    await expect(ticketOf(page, drink)).toHaveCount(1);
    await expect(ticketOf(page, drink).getByTestId('cocina-moved-tag')).toHaveCount(0);

    // Again, with a right click (a mouse's long press), and this time it stays.
    await dishButton(ticketOf(page, drink), drink).click({ button: 'right' });
    await page
      .getByRole('group', { name: `Pasar a otra estación: 1 ${drink}` })
      .getByRole('button', { name: `Pasar 1 ${drink} a Barra` })
      .click();
    await expect(page.getByTestId('cocina-moved')).toContainText(`${drink} pasó a Barra.`);
    await expect(ticketOf(page, drink)).toHaveCount(0);
    await expect(page.getByTestId('cocina-moved')).toHaveCount(0, { timeout: 15_000 });

    // Barra has it, as its own ticket, tagged where it came from.
    await station(page, 'Barra');
    const atBarra = ticketOf(page, drink);
    await expect(atBarra).toHaveCount(1);
    await expect(atBarra.getByTestId('cocina-moved-tag')).toHaveText('Pasó de Cocina');
    await station(page, 'Cocina');
    await expect(ticketOf(page, drink)).toHaveCount(0);

    // The waiter's order says where the drink is now.
    await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
    await floorDrawn(page);
    await tile(page, label).click();
    await expect(page.getByTestId('moved-to')).toHaveText(' · En Barra');
    // Shown, not only in the page: a tablet shrinks a plain "Enviado" mark to its check
    // (font-size 0) and a phone keeps it for a screen reader only (a 1 px box).
    await expectReadable(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await expectReadable(page);
  });
});
