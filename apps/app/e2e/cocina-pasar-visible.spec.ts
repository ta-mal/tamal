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
 * TM-2335 (proposed, recommended default, blind loop r172): each dish row on a Cocina ticket has a
 * visible "Pasar a…" button, so a cook who was never told about the long press finds it. It opens
 * the same row as the long press ("Barra", "Cancelar"); the row's own tap still marks the dish
 * done. Against the shared mock: the test makes its own dish (at Cocina, the wrong slip) and
 * archives it after, has its own table and keeps its sales on the tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
// A short name ("1 × Agua ab12"): it stays on one line beside the button on a 280 px ticket.
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 6)}`;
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

async function sendDrinks(page: Page, label: string, drinks: string[]): Promise<void> {
  await tile(page, label).click();
  for (const drink of drinks) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(drink);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(drink) }));
  }
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
  await leaveOrder(page);
  await floorDrawn(page);
}

const SIZES = [
  { name: 'a 1024x768 tablet', width: 1024, height: 768 },
  { name: 'a 390x844 phone', width: 390, height: 844 },
];

test.describe('Cocina: a visible "Pasar a…" on each dish (TM-2335)', () => {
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

  for (const size of SIZES) {
    test(`on ${size.name} the cook sees "Pasar a…" on the dish and moves it to Barra, the tap still marks done`, async ({
      page,
    }) => {
      test.setTimeout(170_000);
      await page.setViewportSize({ width: size.width, height: size.height });
      const label = await giveOwnTable(page);
      const drink = unique('Agua');
      await makeDrinkAtCocina(page, drink);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await floorDrawn(page);
      await sendDrinks(page, label, [drink]);

      await openCocina(page);
      await station(page, 'Cocina');
      const atCocina = ticketOf(page, drink);
      await expect(atCocina).toHaveCount(1);
      const row = atCocina.getByTestId('cocina-line');
      const pass = row.getByRole('button', { name: new RegExp(`^Pasar a….*${drink}`) });

      // Seen without any gesture: a button of at least 44 px inside the row, apart from the tap
      // that marks the dish done, which it does not overlap at its left end.
      await expect(pass).toBeVisible();
      const box = await pass.boundingBox();
      const rowBox = await row.boundingBox();
      const tapBox = await dishButton(atCocina, drink).boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.y ?? 0).toBeGreaterThanOrEqual((rowBox?.y ?? 0) - 1);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(
        (rowBox?.y ?? 0) + (rowBox?.height ?? 0) + 1,
      );
      // It sits at the row's right end and the dish's name stays clear of it.
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeGreaterThan(
        (tapBox?.x ?? 0) + (tapBox?.width ?? 0) - 24,
      );
      // Every line of the dish (options, note, seat too) stops short of the button: the tap
      // keeps 32 px or more of padding at its end, and the row is no taller than a plain one.
      const padEnd = await dishButton(atCocina, drink).evaluate((el) =>
        Number.parseFloat(getComputedStyle(el).paddingInlineEnd),
      );
      expect(padEnd).toBeGreaterThanOrEqual(32);
      expect(rowBox?.height ?? 999).toBeLessThan(64);
      // All the text of the dish's tap (name, and any option, note or seat line), not the name only.
      const textRight = await dishButton(atCocina, drink).evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return Math.max(...Array.from(range.getClientRects(), (r) => r.right));
      });
      expect(textRight).toBeLessThanOrEqual((box?.x ?? 0) + 1);

      // Its tap opens the same row as the long press and marks nothing done.
      await pass.click();
      const group = page.getByRole('group', { name: `Pasar a otra estación: 1 ${drink}` });
      await expect(group).toBeVisible();
      await expect(row).toHaveAttribute('data-done', 'false');
      await group.getByRole('button', { name: `Pasar 1 ${drink} a Barra` }).click();
      await expect(page.getByTestId('cocina-moved')).toContainText(`${drink} pasó a Barra.`);
      await expect(ticketOf(page, drink)).toHaveCount(0);

      // Barra has it, tagged where it came from; the waiter's order is still open there.
      await station(page, 'Barra');
      const atBarra = ticketOf(page, drink);
      await expect(atBarra).toHaveCount(1);
      await expect(atBarra.getByTestId('cocina-moved-tag')).toHaveText('Pasó de Cocina');
      await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
      await floorDrawn(page);
      await tile(page, label).click();
      await expect(page.getByTestId('moved-to')).toHaveText(' · En Barra');
    });
  }

  test('the tap on the dish still marks it done, and a done dish offers no "Pasar a…"', async ({
    page,
  }) => {
    test.setTimeout(170_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const label = await giveOwnTable(page);
    const drink = unique('Agua');
    const other = unique('Agua');
    await makeDrinkAtCocina(page, drink);
    await makeDrinkAtCocina(page, other);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);
    await sendDrinks(page, label, [drink, other]);
    await openCocina(page);
    await station(page, 'Cocina');
    // Two dishes on one ticket: marking the first done leaves the ticket on screen.
    const atCocina = ticketOf(page, drink);
    const first = atCocina.getByTestId('cocina-line').filter({ hasText: drink });
    const second = atCocina.getByTestId('cocina-line').filter({ hasText: other });
    await expect(first.getByRole('button', { name: /^Pasar a…/ })).toBeVisible();
    await dishButton(atCocina, drink).click();
    await expect(first).toHaveAttribute('data-done', 'true');
    await expect(first.getByRole('button', { name: /^Pasar a…/ })).toHaveCount(0);
    await expect(second.getByRole('button', { name: /^Pasar a…/ })).toBeVisible();
  });
});
