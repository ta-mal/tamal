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
 * #1673 (proposed, recommended default, waiter loop r22): "Rehacer" on a dish whose ticket is still
 * open in Cocina replaces it. The cook sees one ticket for the dish, the REHACER ("REEMPLAZA al
 * anterior", "Cambio: Sin cebolla"), and the old one struck on "Listas" ("REEMPLAZADO · ver
 * REHACER", nothing to take back): one "Listo" clears the dish. After the dish's "Listo" the
 * REHACER is a ticket of its own, as before (#1597). Against the shared mock: each test has its own
 * table and dish, keeps its sales on the tablet and archives its dish when it ends. The rules are
 * pinned on fixed clocks by `orderStore.replace.test.ts` and `remakeReplaces.vectors.test.ts`.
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

/** A tablet of its own, its own table and dish; the dish sent, the order screen open. */
async function sentDish(page: Page): Promise<{ label: string; dish: string }> {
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
  await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
  return { label, dish };
}

/** Rehacer, "Sin cebolla", "Enviar a cocina": the waiter's taps, counted. */
async function remake(page: Page, dish: string): Promise<number> {
  let taps = 0;
  const tap = async (target: Locator) => {
    await expect(target).toBeVisible();
    await expect(target).toBeEnabled();
    taps += 1;
    await target.click();
  };
  await tap(page.getByRole('button', { name: `Rehacer ${dish}`, exact: true }));
  const sheet = page.getByRole('dialog', { name: `Rehacer ${dish}` });
  await expect(sheet).toBeVisible();
  const chip = sheet.getByRole('button', { name: 'Sin cebolla', exact: true });
  await tap(chip);
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await tap(sheet.getByRole('button', { name: 'Enviar a cocina' }));
  await expect(sheet).toHaveCount(0);
  await expect(
    page.getByRole('status').filter({ hasText: 'Rehacer enviado a cocina.' }),
  ).toHaveCount(1);
  return taps;
}

async function openCocina(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  await expect(page.getByTestId('cocina')).toBeVisible();
  await expect(page.getByTestId('cocina-listas-chip')).toBeVisible();
}

test.describe('Rehacer replaces a ticket still open in Cocina (#1673)', () => {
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

  test('one ticket for the dish: the REHACER replaces the open one, one Listo clears it', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const { label, dish } = await sentDish(page);

    expect(await remake(page, dish)).toBe(3);

    await openCocina(page);
    const pending = ticketsOf(page, dish);
    await expect(pending).toHaveCount(1);
    await expect(pending.getByTestId('cocina-remake-tag')).toHaveText('REHACER');
    await expect(pending.getByTestId('cocina-remake-replaces')).toHaveText('REEMPLAZA al anterior');
    await expect(pending.getByTestId('cocina-remake-change')).toHaveText('Cambio: Sin cebolla');

    // The old ticket is on Listas, struck, labelled, with nothing to take back.
    await page.getByTestId('cocina-listas-chip').click();
    const row = page.getByTestId('cocina-listas-row').filter({ hasText: dish });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(`Mesa ${label}`);
    await expect(row.getByTestId('cocina-listas-replaced')).toHaveText('REEMPLAZADO · ver REHACER');
    await expect(row.locator('s')).toContainText(dish);
    await expect(row.getByRole('button', { name: /^Volver a cocina/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Ver pendientes' }).click();
    await expect(page.getByTestId('cocina-listas')).toHaveCount(0);

    // The cook's taps: one Listo, and the dish is off the wall.
    const listo = ticketsOf(page, dish).getByRole('button', { name: /^Listo/ });
    await expect(listo).toBeEnabled();
    await listo.click();
    await expect(ticketsOf(page, dish)).toHaveCount(0);
  });

  test('after the dish was marked Listo, the REHACER is a ticket of its own', async ({ page }) => {
    test.setTimeout(150_000);
    const { label, dish } = await sentDish(page);
    await leaveOrder(page);
    await floorDrawn(page);
    await openCocina(page);
    await expect(ticketsOf(page, dish)).toHaveCount(1);
    await ticketsOf(page, dish)
      .getByRole('button', { name: /^Listo/ })
      .click();
    await expect(ticketsOf(page, dish)).toHaveCount(0);
    // Its "Deshacer" runs out: the "Listo" is saved.
    await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
      timeout: 15_000,
    });

    await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
    await floorDrawn(page);
    await tile(page, label).click();
    await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
    expect(await remake(page, dish)).toBe(3);

    await openCocina(page);
    const pending = ticketsOf(page, dish);
    await expect(pending).toHaveCount(1);
    await expect(pending.getByTestId('cocina-remake-tag')).toHaveText('REHACER');
    await expect(pending.getByTestId('cocina-remake-replaces')).toHaveCount(0);
    await page.getByTestId('cocina-listas-chip').click();
    const row = page.getByTestId('cocina-listas-row').filter({ hasText: dish });
    await expect(row).toContainText(/lista (ahora|hace \d+ min)/);
    await expect(row.getByTestId('cocina-listas-replaced')).toHaveCount(0);
    await expect(row.getByRole('button', { name: /^Volver a cocina/ })).toBeVisible();
  });

  test('#1685: a dish already served, its Listo taken back, gets a REHACER of its own', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const { label, dish } = await sentDish(page);
    await leaveOrder(page);
    await floorDrawn(page);
    await openCocina(page);
    await ticketsOf(page, dish)
      .getByRole('button', { name: /^Listo/ })
      .click();
    await expect(ticketsOf(page, dish)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
      timeout: 15_000,
    });

    // The waiter takes it to the table: "Lista para servir", saved once its "Deshacer" is gone.
    await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
    await floorDrawn(page);
    const chip = page.getByRole('button', {
      name: `Mesa ${label}, Lista para servir. Toca cuando la sirvas.`,
    });
    await expect(chip).toBeEnabled();
    await chip.click();
    await expect(chip).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
      timeout: 15_000,
    });

    // The cook takes the Listo back: the dish has no Listo, but it went to the table.
    await openCocina(page);
    await page.getByTestId('cocina-listas-chip').click();
    const row = page.getByTestId('cocina-listas-row').filter({ hasText: dish });
    const recall = row.getByRole('button', { name: `Volver a cocina: Mesa ${label}` });
    await expect(recall).toBeEnabled();
    await recall.click();
    await expect(page.getByTestId('cocina-listas')).toHaveCount(0);
    await expect(ticketsOf(page, dish)).toHaveCount(1);

    await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
    await floorDrawn(page);
    await tile(page, label).click();
    await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
    expect(await remake(page, dish)).toBe(3);

    // Cocina: the REHACER is a ticket of its own, no "REEMPLAZA"; the first ticket stays.
    await openCocina(page);
    const pending = ticketsOf(page, dish);
    await expect(pending).toHaveCount(2);
    await expect(pending.getByTestId('cocina-remake-tag')).toHaveCount(1);
    await expect(pending.getByTestId('cocina-remake-change')).toHaveText('Cambio: Sin cebolla');
    await expect(pending.getByTestId('cocina-remake-replaces')).toHaveCount(0);
  });
});
