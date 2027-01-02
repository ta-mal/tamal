import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  lockTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { withLocationLock } from './locationLock';
import { navigation } from './shell-helpers';

/**
 * TM-2322 (waiter loop r167, proposed, recommended default): a guest asks for a factura after the
 * table closed. Ana charges and closes the bill, then from Mesas > Cuentas cerradas opens it, taps
 * "Pide factura" (no PIN, no reopen), types the RFC and the correo and saves; the account reads
 * "Factura pedida" and Marisol sees the request in Caja > Facturas pendientes. The table and the
 * dish are this test's own; the setting of the location is put back as it was.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const RFC = 'EKU9003173C9';
const EMAIL = 'invitado@taqueria.example';
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

async function locationUrl(page: Page): Promise<string> {
  const answer = await page.request.get('/v1/locations', { headers: OWNER });
  const [first] = ((await answer.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo has no location.');
  return `/v1/locations/${first.id}`;
}

async function collects(page: Page, url: string): Promise<boolean> {
  const answer = await page.request.get(url, { headers: OWNER });
  return ((await answer.json()) as { waiters_collect?: boolean }).waiters_collect === true;
}

async function setCollect(page: Page, url: string, on: boolean) {
  const done = await page.request.patch(url, { headers: OWNER, data: { waiters_collect: on } });
  expect(done.ok()).toBe(true);
}

test.describe('a guest asks for a factura after the table closed (TM-2322)', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('from Cuentas cerradas, with no PIN; the manager sees it in Facturas pendientes', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await withLocationLock(async () => {
      const url = await locationUrl(page);
      const was = await collects(page, url);
      await setCollect(page, url, true);
      const dish = unique('Tampiqueña');
      let itemId: string | null = null;
      try {
        const label = await giveOwnTable(page);
        const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
        const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
        if (first === undefined) throw new Error('The demo menu has no categories.');
        const made = await page.request.post('/v1/menu/items', {
          headers: OWNER,
          data: { name: dish, category_id: first.id, price: 21000 },
        });
        expect(made.ok()).toBe(true);
        itemId = ((await made.json()) as { id: string }).id;
        await page.addInitScript(() => {
          (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
            print: () => Promise.resolve({ ok: true }),
          };
        });
        await pairByLink(page);

        // Ana sells, charges $210.00 and the table closes.
        await enter(page, 'Ana', '3333');
        await floorDrawn(page);
        await table(page, label).click();
        await orderOpened(page);
        const menu = page.getByRole('region', { name: 'Menú', exact: true });
        await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
        await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
        await page
          .getByRole('region', { name: 'Pedido', exact: true })
          .getByRole('button', { name: /^Enviar/ })
          .click();
        await expect(table(page, label)).toContainText('$210.00');
        await table(page, label).click();
        await page.getByRole('button', { name: 'Cobrar $210.00' }).click();
        const pay = page.getByRole('dialog', { name: 'Cobrar' });
        await pay.getByRole('button', { name: 'Exacto', exact: true }).click();
        const done = page.getByRole('dialog', { name: 'Cobrado' });
        await done.getByRole('button', { name: 'Listo', exact: true }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });

        // At the door the guest asks for the factura: Cuentas cerradas, the account, Pide factura.
        const closed = page
          .getByTestId('closed-checks')
          .locator('.pos-card', { hasText: `Mesa ${label}` });
        await expect(closed).toBeVisible({ timeout: 30_000 });
        await closed.click();
        const account = page.getByTestId('closed-account');
        await expect(account).toBeVisible();
        await account.getByTestId('factura-ask').click();
        const form = page.getByRole('dialog', { name: 'Datos para la factura' });
        await form.getByLabel('RFC', { exact: true }).fill(RFC);
        await form.getByLabel('Correo', { exact: true }).fill(EMAIL);
        await form.getByRole('button', { name: 'Guardar', exact: true }).click();
        await expect(form.getByTestId('factura-saved')).toHaveText(
          'Quedó anotado. Un gerente la verá en Caja.',
        );
        await form.getByRole('button', { name: 'Cerrar', exact: true }).last().click();
        await expect(account.getByTestId('factura-asked')).toHaveText('Factura pedida');
        await expect(account.getByTestId('factura-ask')).toHaveCount(0);
        // Nothing was reopened and no PIN was asked.
        await expect(account.getByRole('button', { name: 'Reabrir cuenta' })).toBeVisible();
        expect(await page.content()).not.toContain(RFC);
        // The request goes up after the sales: wait until the server holds it before Caja reads.
        await expect
          .poll(
            async () => {
              const answer = await page.request.get('/v1/factura-requests?limit=200', {
                headers: OWNER,
              });
              const body = (await answer.json()) as { items?: { table_label: string | null }[] };
              return (body.items ?? []).some((row) => row.table_label === label);
            },
            { timeout: 30_000 },
          )
          .toBe(true);
        await lockTablet(page);

        // Marisol, a manager, sees it in Caja.
        await enter(page, 'Marisol', '1111');
        await navigation(page).getByRole('button', { name: 'Caja' }).click();
        const rows = page.getByTestId('facturas-row');
        await expect(rows).toBeVisible({ timeout: 30_000 });
        await rows.click();
        const list = page.getByRole('dialog', { name: 'Facturas pendientes' });
        const mine = list.getByTestId('factura-item').filter({ hasText: `Mesa ${label} ·` });
        await expect(mine).toHaveCount(1);
        await expect(mine).toContainText(RFC);
        await mine.getByRole('button', { name: 'Hecha', exact: true }).click();
        await expect(mine).toHaveCount(0);
      } finally {
        await setCollect(page, url, was);
        if (itemId !== null) {
          await page.request.delete(`/v1/menu/items/${itemId}`, { headers: OWNER });
        }
      }
    });
  });
});
