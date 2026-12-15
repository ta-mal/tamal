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
    console.log('tm892 refused');
    return Promise.reject(new DOMException('held by the old page', 'NoModificationAllowedError'));
  }
  return realAcquire.apply(this, args);
};
`;

/**
 * What a page cut off while the library made the files of its pool leaves: a folder with one
 * file. The library makes its files only when the folder is empty, so the database would take
 * that one and its journal would find none free (SQLITE_CANTOPEN). Written from a page of the
 * app's own origin, before the app is loaded.
 */
async function leavePoolOfOneFile(page: Page): Promise<void> {
  await page.route('**/tm892-seed', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>seed</title>' }),
  );
  await page.goto('/tm892-seed');
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const pool = await root.getDirectoryHandle('.tamal', { create: true });
    const opaque = await pool.getDirectoryHandle('.opaque', { create: true });
    await opaque.getFileHandle('seed892', { create: true });
  });
}

/**
 * A paired tablet with an order not yet sent on a table of its own, then a reload with the
 * network gone: whatever the tablet shows after it, it can only have read from its own file.
 * `workerPrefix` runs at the top of the next page's database worker. Gives the table's tile.
 */
async function reloadOffline(page: Page, workerPrefix = ''): Promise<ReturnType<Page['locator']>> {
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

  if (workerPrefix !== '') {
    await page.route('**/*wasm.worker*', async (route) => {
      const real = await route.fetch();
      await route.fulfill({ response: real, body: workerPrefix + (await real.text()) });
    });
  }
  await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
  await page.reload();
  await enter(page, 'Ana', '3333');
  return tile;
}

test.describe('the file of the tablet survives a bad start (#892)', () => {
  test('a failed first try to own the file deletes nothing', async ({ page }) => {
    const refusals: string[] = [];
    page.on('worker', (worker) =>
      worker.on('console', (message) => {
        if (message.text() === 'tm892 refused') refusals.push(message.text());
      }),
    );
    // The first load's worker must not be the one refused: the prefix is routed only after it.
    const tile = await reloadOffline(page, STILL_LOCKED);
    await expect(tile).toBeVisible({ timeout: 15_000 });
    await expect(tile).not.toContainText('Libre');
    // The test is only worth something if the refusal really happened in the new page.
    expect(refusals).toEqual(['tm892 refused']);
  });

  test('a pool left with one file is filled up, so the journal has a file (SQLITE_CANTOPEN)', async ({
    page,
  }) => {
    await leavePoolOfOneFile(page);
    const tile = await reloadOffline(page);
    await expect(tile).toBeVisible({ timeout: 15_000 });
    await expect(tile).not.toContainText('Libre');
  });
});

// Milliseconds after pairing at which the page is reloaded: before the app has opened the
// database, while it opens the file, while it applies the snapshot, and just after. Timing
// alone does not prove the fix (the tests above do); these keep the whole path honest.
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
