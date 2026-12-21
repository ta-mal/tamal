import { randomUUID } from 'node:crypto';
import { type BrowserContext, expect, test } from '@playwright/test';
import { leaveOrder } from './helpers';
import { add, billsOnServer, cell, makeDish, tablet, tile, unique } from './two-tablets';

/**
 * Two tablets open one free table at the same time (#1259): each makes its own bill. The tablet
 * that made the newer one folds it into the older by itself (nothing sent, paid or discounted);
 * where it did not, the table and the bill say "Mesa tiene 2 cuentas" with a one-tap "Unir".
 * Each test has a table and dishes of its own in the shared mock.
 */

const opened: BrowserContext[] = [];
const ownTable = () => ({ id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` });

test.describe('two tablets, one free table, two bills (#1259)', () => {
  test.setTimeout(120_000);
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
  });

  test('both tablets offline open the table: they end with one bill and both dishes', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = ownTable();
    const [taco, gringa] = [unique('Taco'), unique('Gringa')];
    await makeDish(page, taco, 7500);
    await makeDish(page, gringa, 7500);
    const a = await tablet(browser, baseURL, own, opened);
    const b = await tablet(browser, baseURL, own, opened);
    await a.context().setOffline(true);
    await b.context().setOffline(true);
    await tile(a, own.label).click();
    await add(a, taco);
    await leaveOrder(a);
    await tile(b, own.label).click();
    await add(b, gringa);
    await leaveOrder(b);
    await a.context().setOffline(false);
    await b.context().setOffline(false);

    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1, dishes: [gringa, taco].sort(), total: 15000 });
    for (const each of [a, b]) {
      await expect(tile(each, own.label)).toContainText('$150.00', { timeout: 30_000 });
      await expect(cell(each, own.label).getByTestId('two-bills')).toHaveCount(0);
    }
  });

  test('one tablet online, the other offline: one bill, no dish twice', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = ownTable();
    const [taco, gringa] = [unique('Taco'), unique('Gringa')];
    await makeDish(page, taco, 7500);
    await makeDish(page, gringa, 7500);
    const a = await tablet(browser, baseURL, own, opened);
    const b = await tablet(browser, baseURL, own, opened);
    await b.context().setOffline(true);
    await tile(a, own.label).click();
    await add(a, taco);
    await leaveOrder(a);
    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 20_000 })
      .toMatchObject({ open: 1 });
    await tile(b, own.label).click();
    await add(b, gringa);
    await leaveOrder(b);
    await b.context().setOffline(false);

    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1, dishes: [gringa, taco].sort(), total: 15000 });
    await expect(tile(a, own.label)).toContainText('$150.00', { timeout: 30_000 });
    await expect(tile(b, own.label)).toContainText('$150.00', { timeout: 30_000 });
  });

  test('the older bill’s tablet sees the band with no Unir; the other tablet joins', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = ownTable();
    const [taco, gringa] = [unique('Taco'), unique('Gringa')];
    await makeDish(page, taco, 7500);
    await makeDish(page, gringa, 7500);
    const a = await tablet(browser, baseURL, own, opened);
    const b = await tablet(browser, baseURL, own, opened);
    await b.context().setOffline(true);
    await tile(a, own.label).click();
    await add(a, taco);
    await leaveOrder(a);
    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 20_000 })
      .toMatchObject({ open: 1 });
    // B makes the newer bill and stays on its screen: only the floor joins by itself.
    await tile(b, own.label).click();
    await add(b, gringa);
    await b.context().setOffline(false);

    const band = cell(a, own.label).getByTestId('two-bills');
    await expect(band).toContainText(`Mesa ${own.label} tiene 2 cuentas`, { timeout: 40_000 });
    // A made the older bill: the only bill that folds is B's, and a bill is only folded by the
    // tablet that made it (a dish would be copied twice), so A's band has no Unir.
    await expect(band.getByRole('button', { name: 'Unir' })).toHaveCount(0);
    // B, still on its bill, joins it with one tap; A's floor ends with one bill.
    await b.getByTestId('two-bills').getByRole('button', { name: 'Unir' }).click();
    await expect(b.getByTestId('order-total')).toHaveText('$150.00');
    await expect(band).toHaveCount(0, { timeout: 30_000 });
    await expect(tile(a, own.label)).toContainText('$150.00', { timeout: 30_000 });
    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1, dishes: [gringa, taco].sort(), total: 15000 });
  });

  test('the newer bill’s screen shows the band and one tap on Unir joins it', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = ownTable();
    const [taco, gringa] = [unique('Taco'), unique('Gringa')];
    await makeDish(page, taco, 7500);
    await makeDish(page, gringa, 7500);
    const a = await tablet(browser, baseURL, own, opened);
    const b = await tablet(browser, baseURL, own, opened);
    await b.context().setOffline(true);
    await tile(a, own.label).click();
    await add(a, taco);
    await leaveOrder(a);
    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 20_000 })
      .toMatchObject({ open: 1 });
    await tile(b, own.label).click();
    await add(b, gringa);
    await b.context().setOffline(false);

    const band = b.getByTestId('two-bills');
    await expect(band).toContainText(`Mesa ${own.label} tiene 2 cuentas`, { timeout: 40_000 });
    await band.getByRole('button', { name: 'Unir' }).click();
    await expect(band).toHaveCount(0);
    await expect(b.getByTestId('order-total')).toHaveText('$150.00');
    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1, dishes: [gringa, taco].sort(), total: 15000 });
  });
});
