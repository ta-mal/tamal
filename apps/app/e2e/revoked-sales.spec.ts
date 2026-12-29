import { enter, giveOwnTable, leaveOrder, pairByLink, tapDish, typePin } from './helpers';
import { expect, type Page, test } from './scoped';
import { navigation } from './shell-helpers';

/**
 * A tablet a manager un-paired goes back to pairing and keeps the sales it has not sent (#924,
 * #143). One sale is made with the push held back; the device is revoked; each way a screen can
 * find out (the stock screen, the PIN session's own check, a QR refund) must end on the pairing
 * screen, and the same sale must reach the server once the tablet is paired again to the same
 * location. The engine's side (outbox rows and orders after `forget`) is in `sync.revoked.test.ts`.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const WAIT = { timeout: 25_000 };
const GONE = 'Un gerente desvinculó esta tablet';
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

/**
 * The tablet's push answers 500 (the sale waits in its outbox) unless this browser's
 * `localStorage` holds `e2e-push-open`. The page's own `fetch` answers, like `keepSalesOnTablet`
 * (#759); that helper has no switch, and this test lets the push through after pairing again.
 */
async function holdPush(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const isPush = new URL(url, window.location.href).pathname === '/v1/pos/sync/push';
      if (!isPush || window.localStorage.getItem('e2e-push-open') === '1') {
        return send(input, init);
      }
      const error = { code: 'internal', message: 'e2e', message_es: 'e2e', details: [] };
      return Promise.resolve(
        new Response(JSON.stringify({ error }), {
          status: 500,
          // tried again at the next poll, not after a pause that grows (#1724, `keepSalesOnTablet`)
          headers: { 'Content-Type': 'application/json', 'Retry-After': '0' },
        }),
      );
    };
  });
}

const pushOpen = (page: Page, open: boolean) =>
  page.evaluate((on) => {
    if (on) window.localStorage.setItem('e2e-push-open', '1');
    else window.localStorage.removeItem('e2e-push-open');
  }, open);

/** A dish of this test's own, so its name tells the sale apart in the push. */
async function ownDish(page: Page, price: number): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  const name = unique('Taco');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category?.id, price },
  });
  expect(made.ok()).toBe(true);
  return name;
}

const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

/** Opens the table's order and adds the dish: the sale now waits in the outbox. */
async function sellOn(page: Page, label: string, dish: string): Promise<void> {
  await table(page, label).click();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
  await expect(page.getByRole('region', { name: 'Pedido' })).toContainText(dish);
}

const revoke = async (page: Page, deviceId: string) => {
  const gone = await page.request.delete(`/v1/devices/${deviceId}`, { headers: OWNER });
  expect(gone.ok()).toBe(true);
};

const ME = '**/v1/me';

/**
 * #2041: the home screen asks `GET /v1/me` every minute, and a revoked tablet's ask finds out too.
 * Where that check is not the way under test, it is held back from the revoke until the pairing
 * screen shows (`pairAgainAndExpectSale` lets it through again).
 */
const holdMe = (page: Page) => page.route(ME, (route) => route.abort());

/** Paired again to the same location: the unsent sale is what the push carries. */
async function pairAgainAndExpectSale(page: Page, dish: string, tableLabel: string) {
  await expect(page.getByRole('heading', { name: GONE })).toBeVisible(WAIT);
  await page.unroute(ME);
  await pushOpen(page, true);
  // The server took it: an ok answer to the push that carries the dish.
  const taken = page.waitForResponse(
    (r) =>
      r.url().endsWith('/v1/pos/sync/push') &&
      r.request().postData()?.includes(dish) === true &&
      r.ok(),
    WAIT,
  );
  await pairByLink(page);
  await taken;
  await enter(page, 'Marisol', '1111');
  await expect(table(page, tableLabel)).not.toContainText('Libre', WAIT);
}

test.describe('a revoked tablet keeps its unsent sales (#924)', () => {
  // #2041: a manager's Mesas asks who works today (#1952) with the PIN session's token, and on a
  // revoked tablet the mock answers that ask `device_revoked` (#2045: the real API's answer
  // differs), so it could find out before the way each test names. Held back in every test, as
  // the pull is.
  test.beforeEach(async ({ page }) => {
    await page.route('**/staff-today**', (route) => route.abort());
  });

  test('found out by the stock screen', async ({ page }) => {
    await holdPush(page);
    await page.route('**/v1/pos/sync/pull**', (route) => route.abort());
    const label = await giveOwnTable(page);
    const dish = await ownDish(page, 3500);
    const deviceId = await pairByLink(page);
    await enter(page, 'Marisol', '1111');
    await expect(page.getByRole('heading', { name: 'Hola, Marisol' })).toBeVisible();
    await sellOn(page, label, dish);
    await leaveOrder(page);

    await navigation(page).getByRole('button', { name: 'Inventario' }).click();
    await expect(page.getByText('Aguacate Hass')).toBeVisible();
    await holdMe(page);
    await revoke(page, deviceId);
    // Away from the stock and back: the screen asks again with the revoked token (it may ask by
    // itself first, then the buttons are gone and the clicks are not needed).
    const quick = { timeout: 3_000 };
    const nav = navigation(page);
    await nav
      .getByRole('button', { name: 'Cocina' })
      .click(quick)
      .then(() => nav.getByRole('button', { name: 'Inventario' }).click(quick))
      .catch(() => undefined);
    await pairAgainAndExpectSale(page, dish, label);
  });

  test('found out by the PIN session’s own check', async ({ page }) => {
    await holdPush(page);
    // Nothing else may notice first: the pull is held back (and who works today, above), so only
    // the session's check can.
    await page.route('**/v1/pos/sync/pull**', (route) => route.abort());
    const label = await giveOwnTable(page);
    const dish = await ownDish(page, 3500);
    const deviceId = await pairByLink(page);
    await enter(page, 'Marisol', '1111');
    await expect(page.getByRole('heading', { name: 'Hola, Marisol' })).toBeVisible();
    await sellOn(page, label, dish);
    await leaveOrder(page);
    await revoke(page, deviceId);
    // The PIN screen comes back (a restart); the session asks who it is, with the dead token.
    await page.reload();
    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
    await enter(page, 'Marisol', '1111');
    await pairAgainAndExpectSale(page, dish, label);
  });

  test('found out by a QR refund', async ({ page }) => {
    test.setTimeout(90_000);
    await holdPush(page);
    // The payment comes back in a pull; once it has, nothing else may notice the revoke first.
    let pullHeld = false;
    await page.route('**/v1/pos/sync/pull**', (route) =>
      pullHeld ? route.abort() : route.continue(),
    );
    const paidLabel = await giveOwnTable(page);
    const waitingLabel = await giveOwnTable(page);
    const dish = await ownDish(page, 4000);
    const waitingDish = await ownDish(page, 3500);
    const deviceId = await pairByLink(page);
    await enter(page, 'Marisol', '1111');
    await expect(page.getByRole('heading', { name: 'Hola, Marisol' })).toBeVisible();

    // The QR sale reaches the server (the guest reads its copy); the next one stays on the tablet.
    await pushOpen(page, true);
    const pushed = page.waitForRequest(
      (r) => r.url().endsWith('/v1/pos/sync/push') && r.postData()?.includes('"lines"') === true,
    );
    await sellOn(page, paidLabel, dish);
    const sent = (await pushed).postDataJSON() as {
      location_id: string;
      orders: { table_id: string }[];
    };
    const tableId = sent.orders[0]?.table_id;
    const issued = await page.request.post(
      `/v1/locations/${sent.location_id}/tables/${tableId}/pay-token`,
      { headers: OWNER },
    );
    const { token } = (await issued.json()) as { token: string };
    const header = { 'Tamal-Table-Token': token };
    let checkId = '';
    await expect
      .poll(async () => {
        const bill = await page.request.get('/v1/guest/bill', { headers: header });
        checkId = ((await bill.json()) as { checks?: { id: string }[] }).checks?.[0]?.id ?? '';
        return checkId;
      }, WAIT)
      .not.toBe('');
    const started = await page.request.post('/v1/guest/checkouts', {
      headers: { ...header, 'Idempotency-Key': unique('k') },
      data: { check_id: checkId, tip: 0 },
    });
    const checkout = ((await started.json()) as { checkout: { id: string } }).checkout.id;
    expect((await page.request.post(`/mock/qr-checkouts/${checkout}/captured`)).ok()).toBe(true);
    const payments = page.getByRole('region', { name: 'Cobros de la cuenta' });
    await expect(payments).toContainText('Pagado por QR · $40.00', WAIT);

    pullHeld = true;
    await pushOpen(page, false);
    await leaveOrder(page);
    await sellOn(page, waitingLabel, waitingDish);
    await leaveOrder(page);
    // The paid order is open (its refund read answered) when the manager un-pairs the tablet:
    // the ask for the refund is what finds out.
    await table(page, paidLabel).click();
    await expect(payments.getByRole('button', { name: 'Reembolsar' })).toBeVisible();
    await holdMe(page);
    await revoke(page, deviceId);
    await payments.getByRole('button', { name: 'Reembolsar' }).click();
    const sheet = page.getByRole('dialog', { name: /^Reembolsar / });
    await sheet.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await pairAgainAndExpectSale(page, waitingDish, waitingLabel);
  });
});
