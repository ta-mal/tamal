import { expect, type Page, test } from './base';
import {
  backToTable,
  closeSheet,
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  lockTablet,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';

/**
 * #2190 (proposed, recommended default "pin-aviso", waiter loop r138). Each test has a tablet of
 * its own (the wrong-PIN counts live on the tablet) and its own dish and table.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Anular / });

test('after a lock ends the pad says what one more wrong PIN costs', async ({ page }) => {
  await pairByLink(page);
  await enter(page, 'Chuy', '0000', { lands: false });
  for (let i = 0; i < 4; i += 1) await typePin(page, '0000');
  await expect(page.getByRole('heading', { name: 'Demasiados intentos' })).toBeVisible();
  // Seed the tablet's own count as it stands a few minutes later (the lock of one minute is
  // over, the five wrong PINs still count), then load the app again: no clock is moved.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('tamal-device', 1);
        open.onerror = () => {
          reject(new Error('IndexedDB did not open'));
        };
        open.onsuccess = () => {
          const tx = open.result.transaction('kv', 'readwrite');
          tx.oncomplete = () => {
            resolve();
          };
          tx.onerror = () => {
            reject(new Error('IndexedDB write failed'));
          };
          const cursor = tx.objectStore('kv').openCursor();
          cursor.onsuccess = () => {
            const at = cursor.result;
            if (at === null) return;
            if (typeof at.key === 'string' && at.key.startsWith('tries:')) {
              at.update({
                wrong: 5,
                lastAt: Date.now() - 180_000,
                waitMs: 60_000,
                origin: 0,
                mono: 0,
              });
            }
            at.continue();
          };
        };
      }),
  );
  await page.reload();
  await page.getByRole('button', { name: /^Chuy / }).click();
  await expect(page.getByText('Un error más y esperas 2 min.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Demasiados intentos' })).toHaveCount(0);
});

test("five wrong manager PINs in a waiter's sheet do not lock the manager's own sign-in", async ({
  page,
}) => {
  const table = await giveOwnTable(page);
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const kitchen = ((await stations.json()) as { items: { id: string; name: string }[] }).items.find(
    (s) => s.name === 'Cocina',
  );
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (kitchen === undefined || category === undefined) throw new Error('The demo has no Cocina.');
  const dish = `Taco ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name: dish, category_id: category.id, price: 4000, station_id: kitchen.id },
  });
  expect(made.ok()).toBe(true);
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${table}$`) }),
    })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${table}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
  await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
  await backToTable(page);
  await expect(ticket(page).getByText('Todo enviado')).toBeVisible();

  await ticket(page)
    .getByRole('button', { name: `Anular ${dish}` })
    .click();
  await sheet(page).getByRole('radio', { name: 'Se acabó' }).click();
  await sheet(page).getByRole('radio', { name: 'No, no se preparó' }).click();
  for (let left = 4; left >= 1; left -= 1) {
    await expect(sheet(page).locator('.pin-key').first()).toBeEnabled();
    await typePin(page, '9999');
    await expect(sheet(page)).toContainText(
      left === 1 ? 'Te queda 1 intento.' : `Te quedan ${left} intentos.`,
    );
  }
  await expect(sheet(page).locator('.pin-key').first()).toBeEnabled();
  await typePin(page, '9999');
  await expect(sheet(page)).toContainText(/intentar de nuevo en/);
  await closeSheet(sheet(page));

  // Marisol, whose PIN was the one guessed at, signs in with no wait.
  await lockTablet(page);
  await enter(page, 'Marisol', '1111');
});
