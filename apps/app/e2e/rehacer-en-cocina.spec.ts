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
 * #1605 (part 2): after a "Rehacer" of a dish already marked Listo (or already served), the
 * table's tile says "En cocina" again, not "Lista para servir", until the cook marks the REHACER
 * Listo; then "Lista para servir" comes back and one tap serves it. Against the shared mock: each
 * test has its own table and dish, keeps its sales on the tablet and archives its dish when it
 * ends. The rules are pinned on fixed clocks by `kitchenWait.remake.test.ts`.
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
const waitOf = (page: Page, label: string) => tile(page, label).getByTestId('tile-kitchen-wait');
const readyChip = (page: Page, label: string) =>
  page.locator('.pos-table-wrap', { has: tile(page, label) }).getByTestId('tile-kitchen-ready');
const ticketsOf = (page: Page, dish: string) =>
  page.getByTestId('cocina-ticket').filter({ hasText: dish });

async function tap(target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  await expect(target).toBeEnabled();
  await target.click();
}

/** A "Deshacer" runs out: what it undoes is saved. */
async function saved(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, { timeout: 15_000 });
}

async function openCocina(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  await expect(page.getByTestId('cocina')).toBeVisible();
  await expect(page.getByTestId('cocina-listas-chip')).toBeVisible();
}

async function openMesas(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
  await floorDrawn(page);
}

/** The cook's "Listo" on the one ticket of the dish waiting at Cocina, saved. */
async function cookMarksListo(page: Page, dish: string): Promise<void> {
  await openCocina(page);
  await expect(ticketsOf(page, dish)).toHaveCount(1);
  await tap(ticketsOf(page, dish).getByRole('button', { name: /^Listo/ }));
  await expect(ticketsOf(page, dish)).toHaveCount(0);
  await saved(page);
}

/** A tablet of its own, its own table and dish; the dish sent and marked Listo; on Mesas. */
async function readyDish(page: Page): Promise<{ label: string; dish: string }> {
  await page.setViewportSize({ width: 1024, height: 768 });
  const label = await giveOwnTable(page);
  const dish = unique('Gringa');
  await makeDish(page, dish);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await floorDrawn(page);
  await tile(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
  await leaveOrder(page);
  await floorDrawn(page);
  await cookMarksListo(page, dish);
  await openMesas(page);
  await expect(readyChip(page, label)).toHaveText('Lista para servir');
  await expect(waitOf(page, label)).toHaveCount(0);
  return { label, dish };
}

/** From Mesas: the table, Rehacer, "Enviar a cocina", back on Mesas. */
async function remake(page: Page, label: string, dish: string): Promise<void> {
  await tile(page, label).click();
  await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
  await tap(page.getByRole('button', { name: `Rehacer ${dish}`, exact: true }));
  const sheet = page.getByRole('dialog', { name: `Rehacer ${dish}` });
  await tap(sheet.getByRole('button', { name: 'Enviar a cocina' }));
  await expect(sheet).toHaveCount(0);
  await expect(
    page.getByRole('status').filter({ hasText: 'Rehacer enviado a cocina.' }),
  ).toHaveCount(1);
  await leaveOrder(page);
  await floorDrawn(page);
}

/** "En cocina" again, with no "Lista para servir"; then the REHACER's Listo brings it back. */
async function waitsForTheRehacer(page: Page, label: string, dish: string): Promise<void> {
  await expect(waitOf(page, label)).toHaveText(/En cocina \d+ min/);
  await expect(readyChip(page, label)).toHaveCount(0);

  await cookMarksListo(page, dish);
  await openMesas(page);
  const chip = readyChip(page, label);
  await expect(chip).toHaveText('Lista para servir');
  await expect(waitOf(page, label)).toHaveCount(0);
  await tap(chip);
  await expect(chip).toHaveCount(0);
  await saved(page);
  await expect(readyChip(page, label)).toHaveCount(0);
  await expect(waitOf(page, label)).toHaveCount(0);
}

test.describe('a Rehacer brings "En cocina" back on the tile (#1605)', () => {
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

  test('a dish marked Listo and remade is "En cocina" until its REHACER is Listo', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const { label, dish } = await readyDish(page);
    await remake(page, label, dish);
    await waitsForTheRehacer(page, label, dish);
  });

  test('a dish already served and remade is "En cocina" until its REHACER is Listo', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const { label, dish } = await readyDish(page);
    await tap(readyChip(page, label));
    await expect(readyChip(page, label)).toHaveCount(0);
    await saved(page);
    await expect(waitOf(page, label)).toHaveCount(0);
    await remake(page, label, dish);
    await waitsForTheRehacer(page, label, dish);
  });
});
