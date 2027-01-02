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
 * #1904 (proposed, "nota-factura"): a guest at the table asks for a factura. Ana (a waiter, the
 * location lets waiters collect) charges the bill and at Cobrado taps "Pide factura", types the
 * RFC and the correo and saves; the button reads "Factura pedida" and the RFC is nowhere on her
 * tablet. Marisol (a manager) opens Caja, sees "Facturas pendientes: N" with that row (found by
 * its table, never by the count: the mock is shared) and taps "Hecha": the row leaves.
 * The sales reach the mock here (no `keepSalesOnTablet`): the table and the dish are this test's
 * own, and the setting of the location is put back as it was.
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

test.describe('a guest asks for a factura (#1904)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('after Exacto, Cobrado does not close itself under an open factura form', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await withLocationLock(async () => {
      const url = await locationUrl(page);
      const was = await collects(page, url);
      await setCollect(page, url, true);
      const dish = unique('Arrachera');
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
        await page
          .getByRole('dialog', { name: 'Cobrar' })
          .getByRole('button', { name: 'Exacto', exact: true })
          .click();
        const done = page.getByRole('dialog', { name: 'Cobrado' });
        await done.getByTestId('factura-ask').click();
        const form = page.getByRole('dialog', { name: 'Datos para la factura' });
        // Past the 1.2 s the sheet used to close itself after Exacto: the form is still there.
        await form.getByLabel('RFC', { exact: true }).fill(RFC);
        await page.waitForTimeout(2_500);
        await expect(form).toBeVisible();
        await form.getByLabel('Correo', { exact: true }).fill(EMAIL);
        await form.getByRole('button', { name: 'Guardar', exact: true }).click();
        await expect(form.getByTestId('factura-saved')).toBeVisible();
        await form.getByRole('button', { name: 'Cerrar', exact: true }).last().click();
        await expect(page.getByTestId('factura-asked')).toHaveText('Factura pedida');
        // With the form closed it leaves by itself again (the Cobrado sheet goes without "Listo").
        await expect(done).toHaveCount(0, { timeout: 10_000 });
      } finally {
        await setCollect(page, url, was);
        if (itemId !== null) {
          await page.request.delete(`/v1/menu/items/${itemId}`, { headers: OWNER });
        }
      }
    });
  });

  test('the waiter saves the data at Cobrado; the manager marks it done in Caja', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await withLocationLock(async () => {
      const url = await locationUrl(page);
      const was = await collects(page, url);
      await setCollect(page, url, true);
      const dish = unique('Costilla');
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

        // Ana sells and charges $210.00 in cash, with change.
        await enter(page, 'Ana', '3333');
        await floorDrawn(page);
        await table(page, label).click();
        await orderOpened(page);
        const menu = page.getByRole('region', { name: 'Menú', exact: true });
        await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
        await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
        await expect(page.getByTestId('order-total')).toHaveText('$210.00');
        await page
          .getByRole('region', { name: 'Pedido', exact: true })
          .getByRole('button', { name: /^Enviar/ })
          .click();
        await expect(table(page, label)).toContainText('$210.00');
        await table(page, label).click();
        await page.getByRole('button', { name: 'Cobrar $210.00' }).click();
        const pay = page.getByRole('dialog', { name: 'Cobrar' });
        await pay.getByRole('button', { name: '$300.00', exact: true }).click();
        const done = page.getByRole('dialog', { name: 'Cobrado' });
        await expect(done.getByTestId('change-due')).toHaveText('Da de cambio $90.00');

        // The guest asks for a factura: the data is typed, saved, and then gone from the screen.
        await done.getByTestId('factura-ask').click();
        const form = page.getByRole('dialog', { name: 'Datos para la factura' });
        const save = form.getByRole('button', { name: 'Guardar', exact: true });
        await expect(save).toBeDisabled();
        await form.getByLabel('RFC', { exact: true }).fill(RFC.toLowerCase());
        await expect(form.getByLabel('RFC', { exact: true })).toHaveValue(RFC);
        await form.getByLabel('Correo', { exact: true }).fill(EMAIL);
        await expect(save).toBeEnabled();
        await save.click();
        await expect(form.getByTestId('factura-saved')).toHaveText(
          'Quedó anotado. Un gerente la verá en Caja.',
        );
        await form.getByRole('button', { name: 'Cerrar', exact: true }).last().click();
        await expect(page.getByTestId('factura-asked')).toHaveText('Factura pedida');
        await expect(page.getByTestId('factura-ask')).toHaveCount(0);
        expect(await page.content()).not.toContain(RFC);
        expect(await page.content()).not.toContain(EMAIL);
        await done.getByRole('button', { name: 'Listo', exact: true }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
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

        // Marisol, a manager, sees it in Caja and marks it done.
        await enter(page, 'Marisol', '1111');
        await navigation(page).getByRole('button', { name: 'Caja' }).click();
        const rows = page.getByTestId('facturas-row');
        await expect(rows).toBeVisible({ timeout: 30_000 });
        await expect(rows).toHaveText(/^Facturas pendientes: \d+$/);
        await rows.click();
        const list = page.getByRole('dialog', { name: 'Facturas pendientes' });
        const mine = list.getByTestId('factura-item').filter({ hasText: `Mesa ${label} ·` });
        await expect(mine).toHaveCount(1);
        await expect(mine).toContainText(RFC);
        await expect(mine).toContainText(EMAIL);
        await expect(mine).toContainText('Pidió Ana');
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
