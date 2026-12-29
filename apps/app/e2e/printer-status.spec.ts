import { expect, type Page } from '@playwright/test';
import { test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * #1972: the printer says how it is before a job, and the red note names why nothing came out.
 * The tablet has one printer behind Cocina; the test plugs in what the native shell will
 * (`window.tamalPrinterTransport`), a program that records what it was sent and reports the
 * paper as out. The mock is shared, so the test makes its own dish and table, and its sale
 * stays on its tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const HOST = '10.0.0.21';

async function plugTransport(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      sent: string[];
      paperOut: boolean;
      tamalPrinterTransport: unknown;
    };
    w.sent = [];
    w.paperOut = false;
    w.tamalPrinterTransport = {
      send: (r: { bytes: Uint8Array }) => {
        w.sent.push(new TextDecoder('latin1').decode(r.bytes));
        return Promise.resolve({ ok: true });
      },
      readStatus: () =>
        Promise.resolve({
          online: !w.paperOut,
          coverOpen: false,
          paperOut: w.paperOut,
          paperLow: false,
          fault: null,
        }),
    };
  });
}

const sent = (page: Page) => page.evaluate(() => (window as unknown as { sent: string[] }).sent);

test('a printer that reports paper out: the red note says why and nothing is sent', async ({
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
  const taco = `Taco ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name: taco, category_id: category.id, price: 4000, station_id: kitchen.id },
  });
  expect(made.ok()).toBe(true);

  await keepSalesOnTablet(page);
  await plugTransport(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 15_000 });
  await page.evaluate(
    ({ stationId, host }) => {
      window.localStorage.setItem(
        'tamal.print.config',
        JSON.stringify({
          version: 1,
          printers: [
            {
              id: 'p-cocina',
              name: 'Impresora Cocina',
              host,
              port: 9100,
              settings: { model: 'epson', paper: 80 },
            },
          ],
          stations: { [stationId]: 'p-cocina' },
          receipts: null,
        }),
      );
    },
    { stationId: kitchen.id, host: HOST },
  );
  await page.reload();
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${table}$`) }),
    })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${table}` })).toBeVisible();

  const order = page.getByRole('region', { name: 'Pedido', exact: true });
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(taco);
  await tapDish(menu.getByRole('button', { name: new RegExp(taco) }));

  await page.evaluate(() => {
    (window as unknown as { paperOut: boolean }).paperOut = true;
  });
  await order.getByRole('button', { name: 'Enviar (1)' }).click();
  await expect(order.getByRole('alert')).toContainText('No se imprimió la comanda de Cocina');
  await expect(order.getByRole('alert')).toContainText('Se acabó el papel');
  expect(await sent(page)).toEqual([]);
});
