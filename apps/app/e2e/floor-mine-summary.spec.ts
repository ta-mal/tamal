import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1535: under "Mis mesas" the line above the tables counts only the waiter's own tables and what
 * her orders still owe; "Todas" keeps the whole floor. The mock is shared and never reset: the
 * table and the dish are this test's own, and the figures are read as differences. Also the Caja
 * buttons on a phone stay inside their card (round 2 nit).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const summary = (page: Page) => page.locator('.pos-floor-summary');
const view = (page: Page) => page.getByRole('group', { name: 'Mostrar' });

async function makeDish(page: Page): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo has no categories.');
  const name = unique('Taco');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 4000 },
  });
  expect(made.ok()).toBe(true);
  return name;
}

/** The pesos on the line, in centavos: "$685.00 por cobrar" is 68500. */
async function dueOf(page: Page): Promise<number> {
  const text = (await summary(page).textContent()) ?? '';
  const match = /\$([\d,]+)\.(\d{2}) por cobrar/.exec(text);
  if (match?.[1] === undefined || match[2] === undefined) throw new Error(`No amount in: ${text}`);
  return Number(match[1].replace(/,/g, '')) * 100 + Number(match[2]);
}

/** What the tiles of "Mis mesas" show, in centavos. */
async function tilesOwed(page: Page): Promise<number> {
  const tiles = page.getByRole('region', { name: 'Mis mesas' }).locator('.pos-table');
  const owed = await tiles.evaluateAll((all) =>
    all.map((tile) => {
      const m = /\$([\d,]+)\.(\d{2})/.exec(tile.textContent);
      return m?.[1] === undefined || m[2] === undefined
        ? 0
        : Number(m[1].replace(/,/g, '')) * 100 + Number(m[2]);
    }),
  );
  return owed.reduce((sum, each) => sum + each, 0);
}

/**
 * The floor is every spec's: Chromium, Firefox and the other workers sell on it while this test
 * runs, so a total read now is not the total read a few seconds later (#1535 failed in CI with a
 * baseline read before the first download had landed, and locally with another test's table
 * joining between two reads). The tablet stops pulling what the others do, so from here the line
 * moves only by what this test sells and hands over. Returns the line once it stops moving.
 */
async function freezeFloor(page: Page): Promise<number> {
  const refused = page.waitForEvent('requestfailed', {
    predicate: (request) => request.url().includes('/v1/pos/sync/pull'),
    timeout: 60_000,
  });
  await page.route('**/v1/pos/sync/pull**', (route) => route.abort());
  // A pull already on its way lands before the next one is refused: the sync runs one at a time.
  await refused;
  let last = await dueOf(page);
  for (let still = 0; still < 3;) {
    await page.waitForTimeout(500);
    const now = await dueOf(page);
    still = now === last ? still + 1 : 0;
    last = now;
  }
  return last;
}

test.describe('the floor summary follows "Mis mesas" (#1535)', () => {
  test('Mis mesas counts only her tables and what they owe; Todas counts the floor', async ({
    page,
  }) => {
    const label = await giveOwnTable(page);
    const dish = await makeDish(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await floorDrawn(page);
    await expect(view(page).getByRole('button', { name: 'Todas' })).toBeVisible();
    await view(page).getByRole('button', { name: 'Todas' }).click();
    await expect(summary(page)).toContainText('ocupadas');
    await expect(table(page, label)).toBeVisible();
    const floorBefore = await freezeFloor(page);
    // Specs that let their sales reach the mock sell as Ana on tables only their own tablet has:
    // those orders are on her line but have no tile here. With the pulls held, that part stays.
    await view(page).getByRole('button', { name: 'Mis mesas' }).click();
    await expect(summary(page)).toContainText(/\d+ mesas? tuyas?/);
    const unseen = (await dueOf(page)) - (await tilesOwed(page));
    // Orders on tables this tablet has no tile for only add to her line, never take from it.
    expect(unseen).toBeGreaterThanOrEqual(0);
    await view(page).getByRole('button', { name: 'Todas' }).click();
    await expect(summary(page)).toContainText('ocupadas');

    await table(page, label).click();
    await orderOpened(page);
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await leaveOrder(page);
    await expect(table(page, label)).toContainText('$40.00');

    // Todas: the whole floor, which grew by her $40.00.
    await expect.poll(() => dueOf(page)).toBe(floorBefore + 4000);
    await expect(summary(page)).toContainText('mesas ocupadas');
    const floorAll = await dueOf(page);

    // Hand the table to Beto: it is his now, so it leaves her line but stays on the floor's.
    await page.getByRole('button', { name: `Acciones de Mesa ${label}` }).click();
    const sheet = page.getByRole('dialog', { name: `Mesa ${label}` });
    await sheet.getByRole('button', { name: 'Cambiar mesero' }).click();
    await sheet.getByRole('button', { name: 'Beto', exact: true }).click();
    await expect(page.getByTestId('floor-toast')).toContainText(
      `Mesa ${label} ahora la atiende Beto.`,
    );
    await expect.poll(() => dueOf(page)).toBe(floorAll);

    // Mis mesas: her tables only. The line names them as hers and never says "ocupadas".
    await view(page).getByRole('button', { name: 'Mis mesas' }).click();
    await expect(view(page).getByRole('button', { name: 'Mis mesas' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(summary(page)).toContainText(/\d+ mesas? tuyas?/);
    await expect(summary(page)).not.toContainText('ocupadas');
    // What her own tables show adds up to what the line says (the demo gives Ana a table too).
    const mine = page.getByRole('region', { name: 'Mis mesas' });
    const owed = await tilesOwed(page);
    await expect.poll(() => dueOf(page)).toBe(owed + unseen);
    // Beto's $40.00 is not on hers (her line is her own tiles, and his table is not among them),
    // and it is still on the floor's line. Not `floorAll - 4000`: the other tables of the floor
    // are other people's and need not be Beto's.
    await expect(mine.locator('.pos-table', { hasText: label })).toHaveCount(0);
    await view(page).getByRole('button', { name: 'Todas' }).click();
    await expect.poll(() => dueOf(page)).toBe(floorAll);
  });
});

/** Inside its card, with the card inside the screen (the phone's Caja, round 2). */
async function expectInside(target: Locator, card: Locator, name: string): Promise<void> {
  const at = await target.boundingBox();
  const frame = await card.boundingBox();
  if (at === null || frame === null) throw new Error(`${name} is not drawn.`);
  expect(at.x + at.width, `${name} runs past the card's right edge`).toBeLessThanOrEqual(
    frame.x + frame.width + 0.5,
  );
  expect(at.x, `${name} starts before the card's left edge`).toBeGreaterThanOrEqual(frame.x - 0.5);
}

for (const width of [390, 360, 320]) {
  test.describe(`Caja on a ${width}px phone`, () => {
    test.use({ viewport: { width, height: 800 } });

    test('Cerrar turno, Entrada, Salida and Corregir stay inside the card', async ({ page }) => {
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await page.getByLabel('Fondo de caja').fill('1000');
      await page.getByRole('button', { name: 'Abrir turno' }).click();
      await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
      await page.getByRole('button', { name: 'Salida de efectivo' }).click();
      const move = page.getByRole('dialog', { name: 'Salida de efectivo' });
      await move.getByLabel('Monto').fill('4500');
      await move.getByLabel('Motivo').selectOption({ label: 'Pago a proveedor' });
      await move.getByRole('button', { name: 'Guardar' }).click();
      await expect(page.getByTestId('cash-row')).toHaveCount(1);
      await expect(page.getByRole('dialog')).toHaveCount(0);

      // The white card is what holds the Caja section.
      const card = page.locator('section.cash').locator('..');
      for (const name of [
        'Cerrar turno',
        'Entrada de efectivo',
        'Salida de efectivo',
        'Corregir',
      ]) {
        await expectInside(page.getByRole('button', { name, exact: true }), card, name);
      }
      // Nothing makes the page itself slide sideways.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
    });
  });
}
