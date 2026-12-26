import { expect, type Page, test } from './base';
import { enter, leaveOrder, pairByLink } from './helpers';

/**
 * The tablet's local database (#142), against the mock API: SQLite in WebAssembly, stored in
 * the browser's private file system. The menu comes from the device, never from the network.
 */

interface Item {
  id: string;
  name: string;
  price: number;
  is_active?: boolean;
}

const OWNER = { Authorization: 'Bearer mock-owner' };

/** A menu item for this browser alone: the mock is shared by the tests running beside these. */
async function itemFor(page: Page, project: string): Promise<Item> {
  const answer = await page.request.get('/v1/menu/items', { headers: OWNER });
  const { items } = (await answer.json()) as { items: Item[] };
  const active = items.filter((i) => i.is_active !== false);
  const chosen = active[project === 'chromium' ? 0 : 1];
  if (chosen === undefined) throw new Error('The demo menu has fewer than two items.');
  return chosen;
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const row = (page: Page, item: Item) => menu(page).locator(`[data-item-id="${item.id}"]`);

/** The menu is on the order screen (#165): open a free table's order, and look a dish up. */
async function openMenu(page: Page): Promise<void> {
  await page.locator('.pos-table', { hasText: 'Libre' }).first().click();
  // The menu is read from the tablet's database, which can take over 5 s on a loaded runner (#1345).
  await expect(menu(page)).toBeVisible({ timeout: 30_000 });
}

async function find(page: Page, item: Item): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(item.name);
}

test.describe('the menu on the tablet (#142)', () => {
  test.describe.configure({ timeout: 240_000 }); // waits of 30 s on a loaded runner (#1345)
  test('appears after the first run, and after a restart with no network', async ({
    page,
  }, info) => {
    const item = await itemFor(page, info.project.name);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await openMenu(page);
    await find(page, item);
    await expect(row(page, item)).toContainText(item.name, { timeout: 30_000 });
    await leaveOrder(page);
    await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 15_000 });

    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await enter(page, 'Ana', '3333');
    await openMenu(page);
    await find(page, item);
    await expect(row(page, item)).toContainText(item.name, { timeout: 30_000 });
    // TM-1563: the order screen keeps its own copy of the chip, shown only on a phone.
    await expect(
      page.getByText('Sin internet · se guarda aquí', { exact: true }).filter({ visible: true }),
    ).toBeVisible({ timeout: 30_000 });
  });

  test('a price changed on the server shows up after the next pull', async ({ page }, info) => {
    const item = await itemFor(page, info.project.name);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await openMenu(page);
    await find(page, item);
    await expect(row(page, item)).toBeVisible({ timeout: 30_000 });
    // A price no other run uses, so this browser sees its own change.
    const price = item.price + 100 + Math.floor(Math.random() * 9000);
    const changed = await page.request.patch(`/v1/menu/items/${item.id}`, {
      headers: OWNER,
      data: { price },
    });
    expect(changed.ok()).toBe(true);
    const shown = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(
      price / 100,
    );
    // The tablet asks every 5 seconds; nothing here asks it to.
    await expect(row(page, item)).toContainText(shown, { timeout: 20_000 });
  });

  test('a tablet a manager un-paired finds out at its next pull', async ({ page }) => {
    const deviceId = await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await openMenu(page);
    await expect(menu(page).locator('li').first()).toBeVisible();
    const gone = await page.request.delete(`/v1/devices/${deviceId}`, { headers: OWNER });
    expect(gone.ok()).toBe(true);
    // The staff list is refreshed every 5 minutes; the pull, every 5 seconds, sees it first.
    const revoked = page.getByRole('heading', { name: 'Un gerente desvinculó esta tablet' });
    await expect(revoked).toBeVisible({ timeout: 20_000 });
    await page.reload();
    await expect(revoked).toBeVisible();
  });

  test('a second tab that un-pairs says it could not empty the file (#695)', async ({ page }) => {
    const deviceId = await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await openMenu(page);
    await expect(menu(page).locator('li').first()).toBeVisible();
    // The first tab owns the file: this one keeps its data only in memory.
    const second = await page.context().newPage();
    await second.goto('/');
    await enter(second, 'Ana', '3333');
    await openMenu(second);
    await expect(menu(second).locator('li').first()).toBeVisible();
    const gone = await page.request.delete(`/v1/devices/${deviceId}`, { headers: OWNER });
    expect(gone.ok()).toBe(true);
    const revoked = second.getByRole('heading', { name: 'Un gerente desvinculó esta tablet' });
    await expect(revoked).toBeVisible({ timeout: 20_000 });
    await expect(second.getByRole('alert')).toContainText('no pudo borrar los datos');
    // The tab that owns the file emptied it and says nothing of the kind.
    await expect(
      page.getByRole('heading', { name: 'Un gerente desvinculó esta tablet' }),
    ).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});
