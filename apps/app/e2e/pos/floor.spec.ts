import type { Order } from '@tamal/api-client';
import { es, formatCentavos } from '../../src/strings';
import { expect, navigation, SIZE_NAMES, SIZES, test } from '../fixtures';
import {
  clippedText,
  openFloor,
  openTable,
  pushFromAnotherDevice,
  settled,
  snapshotOf,
  stickingOut,
  table,
  tooSmall,
} from './pos';

/**
 * The floor (#164) in a real browser, against the mock API: the tables by area and their
 * state, opening a table, the orders with no table, an order from another device, no network,
 * the keyboard, and the layout at every size.
 */

const floorLink = (page: Parameters<typeof navigation>[0]) =>
  navigation(page).getByRole('link', { name: 'Mesas' });

test.describe('the floor', () => {
  test.use({ viewport: SIZES.tabletLandscape });

  test('shows every table by area, free or taken, with who has it and how much', async ({
    page,
    request,
  }) => {
    const served = await snapshotOf(request);
    await openFloor(page);

    for (const area of served.areas) {
      await expect(page.getByRole('heading', { level: 2, name: area.name })).toBeVisible();
    }
    await expect(page.locator('.pos-table')).toHaveCount(served.tables.length);

    // The demo's open order is at table 4: Ana's, three guests, one dish not sent yet. Other
    // tests push copies of it to the same server, so the table may hold more than this one:
    // the order is looked for by its folio, in the list of open orders.
    const demo = served.open_orders.find((order) => order.folio === 'B-0017');
    if (!demo) throw new Error('the demo has an open order');
    await expect(table(page, '4')).toContainText(es.pos.stage.open);
    const card = page
      .getByRole('complementary', { name: es.pos.floor.openOrders })
      .locator('.pos-card', { hasText: 'B-0017' });
    await expect(card).toContainText('Mesa 4');
    await expect(card).toContainText(formatCentavos(demo.totals.total));
    await expect(card).toContainText('Ana');
    await expect(card).toContainText(es.pos.guests(3));
    await expect(card).toContainText(es.pos.unsent(1));

    // A free table says so in words, not only with its dashed outline.
    await expect(table(page, '1')).toContainText(es.pos.stage.free);
    await expect(table(page, '1')).toContainText(es.pos.floor.seats(4));
  });

  test('opens a free table with its guests, and the table shows as taken', async ({ page }) => {
    await openFloor(page);
    await openTable(page, '1', 4);
    await expect(page).toHaveURL(/\/venta\/mesas\/pedido\/[0-9a-f-]{36}$/);
    await expect(page.locator('.topbar-title small')).toContainText(es.pos.guests(4));

    // Back through the navigation: the order stays open, and the floor says whose it is.
    await floorLink(page).click();
    const one = table(page, '1');
    await expect(one).toContainText(es.pos.stage.open);
    await expect(one).toContainText(es.pos.you);
    await expect(one).toContainText(es.pos.guests(4));
    await expect(one).toContainText(formatCentavos(0));

    // Tapping it again goes to the same order: nothing asks for guests twice.
    await one.click();
    await expect(page.getByRole('heading', { level: 1, name: 'Mesa 1' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('the number of guests can be skipped', async ({ page }) => {
    await openFloor(page);
    await openTable(page, '6', null);
    await floorLink(page).click();
    await expect(table(page, '6')).toContainText(es.pos.stage.open);
    await expect(table(page, '6')).not.toContainText('pers.');
  });

  test('two fast taps open one order, not two', async ({ page }) => {
    await openFloor(page);
    await table(page, '5').click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: '2', exact: true })
      .dblclick({ delay: 5 });
    await expect(page.getByRole('heading', { level: 1, name: 'Mesa 5' })).toBeVisible();
    await floorLink(page).click();
    await expect(table(page, '5')).toContainText(es.pos.guests(2));
    // One order: a table with two would say "2 cuentas".
    await expect(table(page, '5')).not.toContainText(es.pos.floor.orders(2));
  });

  test('a table opened by mistake is free again after going back', async ({ page }) => {
    await openFloor(page);
    await openTable(page, '3', 2);
    await page.getByRole('button', { name: es.pos.orderStub.backToFloor }).first().click();
    await expect(page.locator('.toast')).toContainText(es.pos.floor.freed('Mesa 3'));
    await expect(table(page, '3')).toContainText(es.pos.stage.free);
  });

  test('takeaway and quick sale open an order with no table', async ({ page }) => {
    await openFloor(page);
    await page.getByRole('button', { name: es.pos.floor.takeout }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: es.pos.orderTitle.takeout }),
    ).toBeVisible();
    await floorLink(page).click();
    await page.getByRole('button', { name: es.pos.floor.counter }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: es.pos.orderTitle.counter }),
    ).toBeVisible();
    await floorLink(page).click();

    // Its own two: another test may push an order with no table to the same server.
    const elsewhere = page.getByRole('region', { name: es.pos.floor.elsewhere });
    const mine = elsewhere.locator('.pos-card', { hasText: es.pos.you });
    await expect(mine).toHaveCount(2);
    await expect(elsewhere).toContainText(/\d+ pedidos abiertos/);
    await mine.filter({ hasText: es.pos.orderTitle.takeout }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: es.pos.orderTitle.takeout }),
    ).toBeVisible();
  });

  test('the filters: one area, and only my orders', async ({ page }) => {
    await openFloor(page);
    await openTable(page, 'T2', 2);
    await floorLink(page).click();

    const areas = page.getByRole('group', { name: es.pos.floor.areas });
    await areas.getByRole('button', { name: /^Terraza/ }).click();
    await expect(table(page, 'T2')).toBeVisible();
    await expect(table(page, '1')).toHaveCount(0);
    await expect(areas.getByRole('button', { name: /^Terraza/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await areas.getByRole('button', { name: new RegExp(`^${es.pos.floor.allAreas}`) }).click();
    await areas.getByRole('button', { name: new RegExp(`^${es.pos.floor.mine}`) }).click();
    await expect(table(page, 'T2')).toBeVisible();
    // Ana's table and the free ones are someone else's business.
    await expect(table(page, '4')).toHaveCount(0);
    await expect(table(page, '1')).toHaveCount(0);
  });

  test("another device's order shows up after the next pull", async ({ page, request }) => {
    const served = await snapshotOf(request);
    const template = served.open_orders.find((order) => order.folio === 'B-0017');
    const terrace = served.tables.find((each) => each.label === 'T3');
    if (!template || !terrace) throw new Error('the demo has an open order and a table T3');
    await openFloor(page);

    const folio = `E-${String(Date.now()).slice(-6)}`;
    const theirs: Order = {
      ...template,
      id: crypto.randomUUID(),
      folio,
      table_id: terrace.id,
      table_label: terrace.label,
    };
    await pushFromAnotherDevice(request, theirs);

    // Nobody touches this device: the pull of every few seconds brings it.
    await expect(page.getByRole('complementary', { name: es.pos.floor.openOrders })).toContainText(
      folio,
      { timeout: 15_000 },
    );
    await expect(table(page, 'T3')).not.toContainText(es.pos.stage.free);
  });

  test('with no network, opening a table works and the table shows as taken', async ({
    page,
    context,
  }) => {
    await openFloor(page);
    await context.setOffline(true);
    await expect(page.locator('.conn')).toContainText(es.connection.offline);

    await openTable(page, '2', 3);
    await floorLink(page).click();
    await expect(table(page, '2')).toContainText(es.pos.stage.open);
    await expect(table(page, '2')).toContainText(es.pos.guests(3));
    // Saved on the device, waiting for the network.
    await expect(page.locator('.conn')).toContainText(es.connection.pending(1));
  });

  test('an order that is not on the device says so, with the way back', async ({ page }) => {
    await openFloor(page);
    await page.goto(`/venta/mesas/pedido/${crypto.randomUUID()}`);
    await expect(
      page.getByRole('heading', { level: 2, name: es.pos.orderStub.missingTitle }),
    ).toBeVisible();
    await page.getByRole('button', { name: es.pos.orderStub.backToFloor }).last().click();
    await expect(page).toHaveURL('/venta/mesas');
  });
});

test.describe('the floor with a keyboard', () => {
  test.use({ viewport: SIZES.desktop });

  // Safari on a Mac moves to buttons with Option+Tab unless the person changed a setting.
  let tab = 'Tab';
  test.beforeEach(({ browserName }) => {
    tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  });

  test('opens a table and comes back without a pointer', async ({ page }) => {
    await openFloor(page);
    // In reading order: the navigation, the two new orders, the filters, then the tables.
    const seen: string[] = [];
    for (let presses = 0; presses < 40; presses += 1) {
      await page.keyboard.press(tab);
      const name = await page.evaluate(() =>
        (document.activeElement as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
      );
      seen.push(name);
      if (await table(page, '3').evaluate((tile) => tile === document.activeElement)) break;
    }
    await expect(table(page, '3')).toBeFocused();
    const order = [es.pos.floor.takeout, es.pos.floor.counter, es.pos.floor.allAreas].map((text) =>
      seen.findIndex((name) => name.startsWith(text)),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // The focused tile is plainly marked.
    expect(await table(page, '3').evaluate((tile) => getComputedStyle(tile).outlineStyle)).not.toBe(
      'none',
    );

    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: es.pos.floor.openTable('3') });
    await expect(sheet).toBeVisible();
    // Focus is inside the sheet, and stays there.
    await page.keyboard.press(tab);
    await expect(sheet.getByRole('button', { name: '1', exact: true })).toBeFocused();
    await page.keyboard.press(tab);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Mesa 3' })).toBeVisible();
    await expect(page.locator('.topbar-title small')).toContainText(es.pos.guests(2));

    // The first stop of the new screen is the way back.
    await page.keyboard.press(tab);
    await expect(
      page.getByRole('button', { name: es.pos.orderStub.backToFloor }).first(),
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(table(page, '3')).toContainText(es.pos.stage.free);
  });

  test('Escape closes the sheet and focus returns to the table', async ({ page }) => {
    await openFloor(page);
    await table(page, '5').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(table(page, '5')).toBeFocused();
    await expect(table(page, '5')).toContainText(es.pos.stage.free);
  });
});

test.describe('the floor at every size', () => {
  for (const size of SIZE_NAMES) {
    test(`${size}: nothing sticks out, is cut or is too small to tap`, async ({ page }) => {
      await page.setViewportSize(SIZES[size]);
      await openFloor(page);
      await openTable(page, '2', 12);
      await floorLink(page).click();
      await expect(table(page, '2')).toContainText(es.pos.stage.open);
      expect(await stickingOut(page)).toEqual([]);
      expect(await tooSmall(page)).toEqual([]);
      expect(await clippedText(page)).toEqual([]);

      // The list of open orders sits beside the floor where there is room for it.
      const side = page.getByRole('complementary', { name: es.pos.floor.openOrders });
      await expect(side).toBeVisible({
        visible: size === 'tabletLandscape' || size === 'desktop',
      });
      // The two new orders: under a thumb on a phone, in the top bar from a tablet up.
      const takeout = page.getByRole('button', { name: es.pos.floor.takeout });
      await expect(takeout).toHaveCount(1);
      const box = await takeout.boundingBox();
      if (size === 'phone') expect(box?.y ?? 0).toBeGreaterThan(SIZES.phone.height / 2);
      else expect(box?.y ?? 999).toBeLessThan(64);

      await table(page, '5').click();
      const sheet = page.getByRole('dialog');
      await settled(sheet);
      expect(await stickingOut(page)).toEqual([]);
      expect(await tooSmall(page)).toEqual([]);
    });
  }

  for (const viewport of [
    { width: 320, height: 568 },
    { width: 844, height: 390 },
    { width: 1920, height: 1080 },
  ]) {
    test(`${viewport.width}x${viewport.height}: the floor still fits`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openFloor(page);
      await openTable(page, 'T1', 2);
      await floorLink(page).click();
      await expect(table(page, 'T1')).toContainText(es.pos.stage.open);
      expect(await stickingOut(page)).toEqual([]);
      expect(await tooSmall(page)).toEqual([]);
      expect(await clippedText(page)).toEqual([]);
      // Two tables side by side even on the narrowest phone.
      const [first, second] = await Promise.all([
        table(page, '1').boundingBox(),
        table(page, '2').boundingBox(),
      ]);
      expect(second?.y).toBe(first?.y);
    });
  }

  test('text twice as large still fits: it wraps, nothing is cut', async ({ page }) => {
    await page.setViewportSize(SIZES.phone);
    await openFloor(page);
    await openTable(page, '2', 4);
    await floorLink(page).click();
    await expect(table(page, '2')).toContainText(es.pos.stage.open);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    expect(await stickingOut(page)).toEqual([]);
    expect(await clippedText(page)).toEqual([]);
    await table(page, '5').click();
    await settled(page.getByRole('dialog'));
    expect(await stickingOut(page)).toEqual([]);
    expect(await clippedText(page)).toEqual([]);
  });
});
