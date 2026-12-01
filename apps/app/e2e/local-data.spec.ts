import type { Order, PosSnapshot } from '@tamal/api-client';
import type { APIRequestContext, Page } from '@playwright/test';
import { API_URL } from '../playwright.config';
import { es, formatCentavos } from '../src/strings';
import { expect, navigation, signInAs, SIZES, test } from './fixtures';

/**
 * The local database in a real browser (SQLite in WebAssembly, stored by the browser), through
 * the one screen that uses it today: the device check. The same store, sync engine and write
 * layer the POS screens will use.
 */

test.use({ viewport: SIZES.tabletLandscape });

async function snapshotOf(request: APIRequestContext): Promise<PosSnapshot> {
  const me = (await (await request.get(`${API_URL}/v1/me`)).json()) as {
    locations: { id: string }[];
  };
  const answer = await request.get(
    `${API_URL}/v1/pos/snapshot?location_id=${me.locations[0]?.id ?? ''}`,
  );
  return (await answer.json()) as PosSnapshot;
}

/** Opens the device check and waits until the device is in step with the server. */
async function openDiagnostics(page: Page): Promise<void> {
  await page.goto('/diagnostico');
  await expect(page.getByText(es.status.upToDate)).toBeVisible();
  await expect(page.locator('.diag-item').first()).toBeVisible();
}

async function openLocalPanel(page: Page): Promise<void> {
  const panel = page.locator('.diag-local');
  if ((await panel.getAttribute('open')) === null) await page.getByText(es.local.title).click();
}

/** The value beside a name in "Base de datos local". */
function fact(page: Page, name: string) {
  return page.locator('.diag-facts div').filter({ hasText: name }).locator('dd');
}

test.describe('the menu on the device', () => {
  test('appears after the first run, and again after a restart with no network', async ({
    page,
    request,
  }) => {
    const served = await snapshotOf(request);
    await openDiagnostics(page);
    const names = await page.locator('.diag-item-name').allTextContents();
    expect(names).toHaveLength(served.menu_items.filter((item) => item.is_active !== false).length);
    await openLocalPanel(page);
    await expect(fact(page, es.local.catalog)).toContainText(`${served.menu_items.length} `);
    await expect(fact(page, es.local.durability)).toContainText('synchronous=2');

    // This browser keeps the database (Chromium does; a browser that cannot says so on screen).
    test.skip(
      await page.getByText(es.notPersistent).isVisible(),
      'this browser has no place to keep the database between visits',
    );

    // The server is gone, and the app is opened again.
    await page.route(/\/v1\//, (route) => route.abort());
    await page.reload();
    await expect(page.locator('.diag-status')).toHaveText(es.status.offline);
    await expect(page.locator('.diag-item-name')).toHaveText(names);
    // And it still takes an order: saved on the device, counted as waiting to be sent.
    await page.locator('.diag-item:not([disabled])').first().click();
    await expect(page.locator('.diag-order-lines li')).toHaveCount(1);
    await openLocalPanel(page);
    await expect(fact(page, es.local.pending)).toHaveText('1');
  });

  test('shows a price that changed on the server after the next pull, with nobody reloading', async ({
    page,
    request,
    browserName,
  }) => {
    const served = await snapshotOf(request);
    // A dish from the end of the menu, one per engine: the two run at once against one server.
    const dish = served.menu_items
      .filter((item) => item.is_active !== false)
      .at(browserName === 'webkit' ? -2 : -1);
    if (!dish) throw new Error('the demo has a menu');
    await openDiagnostics(page);
    const button = page.locator('.diag-item').filter({ hasText: dish.name });
    await expect(button).toContainText(formatCentavos(dish.price));

    const price = dish.price + 700;
    try {
      const changed = await request.patch(`${API_URL}/v1/menu/items/${dish.id}`, {
        data: { price },
      });
      expect(changed.ok()).toBe(true);
      // The device asks every five seconds.
      await expect(button).toContainText(formatCentavos(price), { timeout: 15_000 });
    } finally {
      await request.patch(`${API_URL}/v1/menu/items/${dish.id}`, { data: { price: dish.price } });
    }
  });
});

test.describe('orders on the device', () => {
  test("another device's order arrives with the next pull and is counted at once", async ({
    page,
    request,
  }) => {
    await openDiagnostics(page);
    await openLocalPanel(page);
    const orders = fact(page, es.local.orders);
    await expect(orders).toContainText('abiertos');
    const openNow = async () => Number(/^(\d+)/.exec(await orders.innerText())?.[1] ?? Number.NaN);
    const before = await openNow();

    // Another device opens a table and pushes it: a copy of the demo's open order, as new.
    const served = await snapshotOf(request);
    const template = served.open_orders.find((order) => order.folio === 'B-0017');
    if (!template) throw new Error('the demo has an open order');
    const theirs: Order = {
      ...template,
      id: crypto.randomUUID(),
      folio: `E-${String(Date.now()).slice(-6)}`,
    };
    const pushed = await request.post(`${API_URL}/v1/pos/sync/push`, {
      data: {
        device_id: template.device_id,
        location_id: template.location_id,
        sent_at: new Date().toISOString(),
        orders: [theirs],
      },
    });
    expect(pushed.ok()).toBe(true);

    await expect.poll(openNow, { timeout: 15_000 }).toBeGreaterThan(before);
    // Nothing of this device is waiting: the order came from the server.
    await expect(fact(page, es.local.pending)).toHaveText('0');
  });

  test('a test order goes through the write layer: saved, totalled, and waiting to be sent', async ({
    page,
    request,
  }) => {
    const served = await snapshotOf(request);
    await openDiagnostics(page);
    const first = page.locator('.diag-item:not([disabled])').first();
    const name = await first.locator('.diag-item-name').innerText();
    const dish = served.menu_items.find((item) => item.name === name);
    if (!dish) throw new Error('the dish is on the menu');
    await first.click();
    await first.click();
    await expect(page.locator('.diag-order-lines li')).toHaveCount(2);
    // The total is the order's own, computed by the money rules as the server will.
    await expect(page.locator('.diag-order-total strong')).not.toHaveText(formatCentavos(0));
    await expect(page.getByText(/Último toque guardado en \d+ ms/)).toBeVisible();
    await openLocalPanel(page);
    await expect(fact(page, es.local.pending)).toHaveText('1');

    // It survives a reload: the order is on the device, not in the page.
    if (!(await page.getByText(es.notPersistent).isVisible())) {
      await page.reload();
      await expect(page.locator('.diag-order-lines li')).toHaveCount(2);
    }
    await page.getByRole('button', { name: es.order.clear }).click();
    await expect(page.locator('.diag-order-lines li')).toHaveCount(0);
    await expect(page.locator('.diag-order-total strong')).toHaveText(formatCentavos(0));
  });
});

test.describe('the database file', () => {
  test('passes its own check after a test order and a pull', async ({ page }) => {
    await openDiagnostics(page);
    await page.locator('.diag-item:not([disabled])').first().click();
    await expect(page.locator('.diag-order-lines li')).toHaveCount(1);
    await openLocalPanel(page);
    await page.getByRole('button', { name: es.local.check }).click();
    await expect(
      page.getByText(/^Base de datos íntegra: \d+ pedidos, 1 por enviar\.$/),
    ).toBeVisible();
  });

  test('is whole after the page is killed in the middle of writing', async ({
    page,
    context,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'killing the page needs the Chromium debugging protocol');
    await openDiagnostics(page);
    await openLocalPanel(page);
    await page.getByRole('button', { name: es.local.burst }).click();
    // It is writing: dozens of changes saved, and the next one on its way.
    await expect(page.getByRole('button', { name: /^Escribiendo… [3-9]\d/ })).toBeVisible({
      timeout: 15_000,
    });

    // The process that holds the page and its database dies, with no warning.
    const crashed = new Promise<void>((resolve) =>
      page.once('crash', () => {
        resolve();
      }),
    );
    const debugger_ = await context.newCDPSession(page);
    void debugger_.send('Page.crash').catch(() => undefined);
    await crashed;

    // The app is opened again on what the crash left.
    const again = await context.newPage();
    await again.goto('/diagnostico');
    await expect(again.locator('.diag-item').first()).toBeVisible();
    await openLocalPanel(again);
    await again.getByRole('button', { name: es.local.check }).click();
    await expect(
      again.getByText(/^Base de datos íntegra: \d+ pedidos, \d+ por enviar\.$/),
    ).toBeVisible({ timeout: 15_000 });
    // What was saved before the crash is there: the orders of the test, waiting to be sent.
    const pending = Number(await fact(again, es.local.pending).innerText());
    expect(pending).toBeGreaterThan(0);
  });
});

test.describe('the connection bar and the data on the device', () => {
  test('says it is fetching the menu when the first load takes long, and then goes away', async ({
    page,
  }) => {
    await page.route(/\/v1\/pos\/snapshot/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      await route.continue();
    });
    await signInAs(page, 'waiter');
    const bar = page.locator('.conn');
    await expect(bar).toContainText(es.connection.syncingFirst);
    await expect(bar).toHaveCount(0, { timeout: 10_000 });
    // In step from here on: the pull of every few seconds never brings the bar back.
    await page.waitForTimeout(6000);
    await expect(bar).toHaveCount(0);
  });

  test('with no network, says how many changes are saved on the device', async ({
    page,
    context,
  }) => {
    await signInAs(page, 'waiter');
    await navigation(page)
      .getByRole('button', { name: /^Cuenta de/ })
      .click();
    await page.getByRole('link', { name: es.account.diagnostics }).click();
    await expect(page.getByText(es.status.upToDate)).toBeVisible();
    await page.locator('.diag-item:not([disabled])').first().click();
    await expect(page.locator('.diag-order-lines li')).toHaveCount(1);
    await page.getByRole('link', { name: es.common.back }).click();

    const bar = page.locator('.conn');
    await expect(bar).toHaveCount(0);
    await context.setOffline(true);
    await expect(bar).toContainText(es.connection.offline);
    await expect(bar).toContainText(es.connection.pending(1));
  });

  test('a person who does not sell never opens the database', async ({ page }) => {
    const sqlite: string[] = [];
    page.on('request', (request) => {
      if (/sqlite|wasm|\/store-/i.test(request.url())) sqlite.push(request.url());
    });
    await signInAs(page, 'kitchen');
    await page.goto('/inventario/conteos');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForTimeout(1500);
    expect(sqlite).toEqual([]);
  });
});
