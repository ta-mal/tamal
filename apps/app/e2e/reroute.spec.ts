import { expect, type Locator, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * A kitchen ticket that did not come out goes to another printer on one tap (#1038), against the
 * mock API. The tablet has two printers set up (Cocina behind the kitchen station, Barra behind
 * nothing); the test plugs in what the native shell will (`window.tamalPrinterTransport`), a
 * program that records what each address was sent and can be told which address is down. The mock
 * is shared, so the test makes its own dish and table, and its sale stays on its tablet.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const KITCHEN_HOST = '10.0.0.11';
const BAR_HOST = '10.0.0.12';

async function plugTransport(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      sent: { host: string; text: string }[];
      downHosts: string[];
      silentHosts: string[];
      tamalPrinterTransport: unknown;
    };
    w.sent = [];
    w.downHosts = [];
    // A printer that took the bytes but never said whether the paper came out.
    w.silentHosts = [];
    w.tamalPrinterTransport = {
      send: (r: { host: string; bytes: Uint8Array }) => {
        if (w.silentHosts.includes(r.host)) {
          return Promise.resolve({ ok: false, reason: 'timeout' });
        }
        if (w.downHosts.includes(r.host)) return Promise.resolve({ ok: false, reason: 'offline' });
        w.sent.push({ host: r.host, text: new TextDecoder('latin1').decode(r.bytes) });
        return Promise.resolve({ ok: true });
      },
    };
  });
}

const sent = (page: Page) =>
  page.evaluate(() => (window as unknown as { sent: { host: string; text: string }[] }).sent);

/**
 * A tablet with two printers, a table with one taco of this test's own, and the kitchen's
 * printer down: "Enviar" was tapped, so the red note is on screen with the other printer offered.
 */
async function failedKitchen(page: Page) {
  {
    const table = await giveOwnTable(page);
    const stations = await page.request.get('/v1/stations', { headers: OWNER });
    const kitchen = (
      (await stations.json()) as { items: { id: string; name: string }[] }
    ).items.find((s) => s.name === 'Cocina');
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
    // The tablet's printers live on the tablet: seeded once its first download is stored.
    await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 15_000 });
    await page.evaluate(
      ({ stationId, kitchenHost, barHost }) => {
        const printer = (id: string, name: string, host: string) => ({
          id,
          name,
          host,
          port: 9100,
          settings: { model: 'epson', paper: 80 },
        });
        window.localStorage.setItem(
          'tamal.print.config',
          JSON.stringify({
            version: 1,
            printers: [
              printer('p-cocina', 'Impresora Cocina', kitchenHost),
              printer('p-barra', 'Impresora Barra', barHost),
            ],
            stations: { [stationId]: 'p-cocina' },
            receipts: null,
          }),
        );
      },
      { stationId: kitchen.id, kitchenHost: KITCHEN_HOST, barHost: BAR_HOST },
    );
    await page.reload();
    await enter(page, 'Ana', '3333');
    await page
      .locator('.pos-table', {
        has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${table}$`) }),
      })
      .click();
    await page.getByRole('button', { name: 'Abrir pedido' }).click();
    await expect(page.getByRole('heading', { name: `Mesa ${table}` })).toBeVisible();

    const order = page.getByRole('region', { name: 'Pedido', exact: true });
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(taco);
    await menu.getByRole('button', { name: new RegExp(taco) }).click();

    // The kitchen's printer is down: the red note says so and offers the other printer.
    await page.evaluate((host) => {
      (window as unknown as { downHosts: string[] }).downHosts.push(host);
    }, KITCHEN_HOST);
    await order.getByRole('button', { name: 'Enviar (1)' }).click();
    await expect(order.getByRole('alert')).toContainText('No salió el ticket de Cocina');
    // Its own printer is not offered as "another" one.
    await expect(order.getByRole('button', { name: /a Impresora Cocina$/ })).toHaveCount(0);
    expect(await sent(page)).toEqual([]);
    return { table, taco, order };
  }
}

const toBar = (order: Locator) =>
  order.getByRole('button', { name: 'Enviar la comanda de Cocina a Impresora Barra' });

test.describe('send a failed kitchen ticket to another printer (#1038)', () => {
  test('one tap on the red note prints it on the other printer and the table is done', async ({
    page,
  }) => {
    const { table, taco, order } = await failedKitchen(page);
    await toBar(order).click();

    // It came out on the bar's printer, and the table is done (back on Mesas with the toast).
    await expect.poll(async () => (await sent(page)).map((s) => s.host)).toEqual([BAR_HOST]);
    expect((await sent(page))[0]?.text.toLowerCase()).toContain(taco.toLowerCase());
    await expect(page.getByTestId('sent-toast')).toContainText(
      `Mesa ${table}: la comanda de Cocina salió en Impresora Barra`,
    );
    await page.getByTestId('sent-toast').getByRole('button', { name: 'Volver a la mesa' }).click();
    await expect(order.getByText('Todo enviado')).toBeVisible();
  });

  test('a reroute that times out asks "¿Salió?" and never offers a second reroute', async ({
    page,
  }) => {
    const { order } = await failedKitchen(page);
    await page.evaluate((host) => {
      (window as unknown as { silentHosts: string[] }).silentHosts.push(host);
    }, BAR_HOST);
    await toBar(order).click();

    // The ticket may be on paper at the bar: the question names the bar's printer, and no other
    // button to tap comes.
    await expect(page.getByTestId('print-unsure')).toBeVisible();
    await expect(
      page.getByRole('dialog', {
        name: '¿Salió la comanda de Cocina en Impresora Barra? No sabemos si se imprimió.',
      }),
    ).toBeVisible();
    await expect(toBar(order)).toHaveCount(0);
    expect(await sent(page)).toEqual([]);
  });

  /** The reroute to the bar timed out: "¿Salió?" is up, and the bar answers again. */
  async function barTimedOut(page: Page) {
    const setup = await failedKitchen(page);
    await page.evaluate((host) => {
      (window as unknown as { silentHosts: string[] }).silentHosts.push(host);
    }, BAR_HOST);
    await toBar(setup.order).click();
    const sheet = page.getByTestId('print-unsure');
    await expect(sheet).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as { silentHosts: string[] }).silentHosts.length = 0;
    });
    return { ...setup, sheet };
  }

  test('after a reroute times out, "Reimprimir" prints the copy at the bar, not the dead kitchen printer', async ({
    page,
  }) => {
    const { table, sheet } = await barTimedOut(page);
    await sheet.getByRole('button', { name: 'Reimprimir' }).click();

    await expect.poll(async () => (await sent(page)).map((s) => s.host)).toEqual([BAR_HOST]);
    await expect(page.getByTestId('sent-toast')).toContainText(
      `Mesa ${table}: la comanda de Cocina salió en Impresora Barra`,
    );
  });

  test('after a reroute times out, a failed copy never offers another reroute', async ({
    page,
  }) => {
    const { order, sheet } = await barTimedOut(page);
    // The bar is now down too: the copy fails, and the first ticket may still be on paper there.
    await page.evaluate((host) => {
      (window as unknown as { downHosts: string[] }).downHosts.push(host);
    }, BAR_HOST);
    await sheet.getByRole('button', { name: 'Reimprimir' }).click();
    await expect(order.getByRole('alert')).toContainText('No salió el ticket de Cocina');
    await expect(page.getByTestId('print-unsure')).toHaveCount(0);
    await expect(toBar(order)).toHaveCount(0);
    expect(await sent(page)).toEqual([]);
  });

  test('a dish taken off after the failure is no longer offered, and the buttons fit at 1024x768', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const { taco, order } = await failedKitchen(page);
    await expect(toBar(order)).toBeVisible();
    await expect(order.getByRole('button', { name: 'Enviar (1)' })).toBeInViewport();
    await expect(toBar(order)).toBeInViewport();

    // The old ticket is not the order any more: nothing is offered that would print it.
    await order.getByRole('button', { name: `Quitar ${taco}` }).click();
    await expect(toBar(order)).toHaveCount(0);
    expect(await sent(page)).toEqual([]);
  });
});
