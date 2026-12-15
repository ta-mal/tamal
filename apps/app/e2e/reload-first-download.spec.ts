import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * A reload while the tablet's first download is still running (#892): a waiter, a power cut or a
 * crash can end the page at any moment after pairing, and the old page may still hold the
 * database file when the new one asks for it. The next page must open its local database anyway,
 * keep what the tablet stored (a sale not yet sent included) and never leave Caja empty.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };

/**
 * The browser's file API says "held by the old page" for the first file the new worker asks for
 * (the rest of that try succeeds), as a slow dying page would. The library's own check of the API
 * (a scratch file) is let through. Without `preserveOnInitFailure` the library answers that
 * failure by deleting the whole folder of the file: the database and every unsent sale.
 */
const STILL_LOCKED = `
const realAcquire = FileSystemFileHandle.prototype.createSyncAccessHandle;
let refused = 0;
FileSystemFileHandle.prototype.createSyncAccessHandle = function (...args) {
  if (refused < 1 && !this.name.includes('sync-check')) {
    refused += 1;
    return Promise.reject(new DOMException('held by the old page', 'NoModificationAllowedError'));
  }
  return realAcquire.apply(this, args);
};
`;

test.describe('a failed first try to own the file (#892)', () => {
  test('keeps what the tablet stored, an order not yet sent included', async ({ page }) => {
    const label = await giveOwnTable(page);
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
    const name = `Agua ${Math.random().toString(36).slice(2, 7)}`;
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: first?.id, price: 3500, modifier_group_ids: [] },
    });
    expect(made.ok()).toBe(true);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 15_000 });
    const tile = page.locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: label }),
    });
    await tile.click();
    await page.getByRole('button', { name: 'Abrir pedido' }).click();
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await menu.getByRole('button', { name: new RegExp(name) }).click();
    await page.getByRole('button', { name: 'Volver a las mesas' }).click();
    await expect(tile).not.toContainText('Libre');

    // The next page cannot own the file at its first try, and the network is gone: whatever the
    // tablet shows now it can only have read from its own file.
    await page.route('**/*wasm.worker*', async (route) => {
      const real = await route.fetch();
      await route.fulfill({ response: real, body: STILL_LOCKED + (await real.text()) });
    });
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await enter(page, 'Ana', '3333');
    await expect(tile).toBeVisible({ timeout: 15_000 });
    await expect(tile).not.toContainText('Libre');
  });
});

// Milliseconds after pairing at which the page is reloaded: before the app has opened the
// database, while it opens the file, while it applies the snapshot, and just after.
const CUTS_MS = [0, 120, 400, 1100] as const;

function databaseErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && message.text().includes('SQLITE_'))
      errors.push(message.text());
  });
  return errors;
}

test.describe('a reload during the first download (#892)', () => {
  for (const cut of CUTS_MS) {
    test(`reloaded ${cut} ms after pairing, the tablet still opens and downloads`, async ({
      page,
    }) => {
      const errors = databaseErrors(page);
      await pairByLink(page);
      await page.waitForTimeout(cut);
      await page.reload();
      await enter(page, 'Beto', '2222');
      await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 30_000 });
      await navigation(page).getByRole('button', { name: 'Caja' }).click();
      await expect(page.getByRole('heading', { name: 'No hay un turno abierto' })).toBeVisible({
        timeout: 15_000,
      });
      expect(errors).toEqual([]);
    });
  }
});
