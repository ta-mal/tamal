import { randomUUID } from 'node:crypto';
import { type BrowserContext, expect, test } from '@playwright/test';
import { leaveOrder } from './helpers';
import {
  add,
  billsOnServer,
  cell,
  makeDish,
  serverOrders,
  tablet,
  tile,
  unique,
} from './two-tablets';

/**
 * #1431: two tablets open one free table and the tablet that made the newer bill goes away (it
 * is closed, off or out of range) before it joins it. The bill stays two bills on the other
 * tablet; the band says the other tablet will join them, and once that tablet has had its time
 * (20 seconds) any tablet that holds both bills offers "Unir" and one tap joins them. Each test
 * has a table and dishes of its own in the shared mock.
 */

const opened: BrowserContext[] = [];
const ownTable = () => ({ id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` });

test.describe('the tablet that made a bill is gone: another tablet joins it (#1431)', () => {
  test.setTimeout(150_000);
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
  });

  test('the band waits for the maker, then offers Unir on the tablet that holds both bills', async ({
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
    // B's bill is the newer one.
    await tile(b, own.label).click();
    await add(b, gringa);
    await leaveOrder(b);

    // B sends its bill alone (A's is still on A), then it is gone before it ever sees A's.
    await b.context().setOffline(false);
    await expect
      .poll(() => billsOnServer(page, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1, dishes: [gringa] });
    await b.context().close();

    await a.context().setOffline(false);
    const band = cell(a, own.label).getByTestId('two-bills');
    await expect(band).toContainText('2 cuentas', { timeout: 40_000 });
    await expect(band).toContainText('La otra tablet las unirá.');
    // Nothing joins while the maker still has its time, and nobody joins it by itself later.
    await expect(band.getByTestId('two-bills-join')).toBeVisible({ timeout: 60_000 });
    await expect(band).not.toContainText('La otra tablet las unirá.');
    await band.getByTestId('two-bills-join').click();

    await expect
      .poll(() => billsOnServer(page, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1, dishes: [gringa, taco].sort(), total: 15000 });
    await expect(tile(a, own.label)).toContainText('$150.00');
    await expect(cell(a, own.label).getByTestId('two-bills')).toHaveCount(0);
  });

  test('two tablets tap Unir at the same time: every dish is on the bill once', async ({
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
    await b.context().setOffline(false);
    await expect
      .poll(() => billsOnServer(page, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1, dishes: [gringa] });
    await b.context().close();

    // Neither of the two tablets that hold both bills may send until both have tapped.
    let mayPush = false;
    const hold = (tablet: typeof a) =>
      tablet.context().route('**/v1/pos/sync/push', (route) =>
        mayPush
          ? route.continue()
          : route.fulfill({
              status: 429,
              headers: { 'retry-after': '3' },
              contentType: 'application/json',
              body: JSON.stringify({ code: 'rate_limited', message: 'wait' }),
            }),
      );
    await a.context().setOffline(false);
    await expect
      .poll(() => billsOnServer(page, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 2, dishes: [gringa, taco].sort() });
    const c = await tablet(browser, baseURL, own, opened);
    await hold(a);
    await hold(c);
    const joins = [a, c].map((each) => cell(each, own.label).getByTestId('two-bills-join'));
    for (const join of joins) await expect(join).toBeVisible({ timeout: 60_000 });
    await Promise.all(joins.map((join) => join.click()));
    for (const each of [a, c]) await expect(tile(each, own.label)).toContainText('$150.00');
    mayPush = true;

    await expect
      .poll(() => billsOnServer(page, own.id), { timeout: 60_000 })
      .toMatchObject({ open: 1, dishes: [gringa, taco].sort(), total: 15000 });
    // Both tablets' pushes have landed by now (the other one's is the later, and is the test):
    // the table still has each dish once.
    await a.waitForTimeout(10_000);
    expect(await billsOnServer(page, own.id)).toMatchObject({
      open: 1,
      dishes: [gringa, taco].sort(),
      total: 15000,
    });
    // Nothing is held for a manager either (the mock's dishes are unknown to its menu check).
    const flags = (await serverOrders(page, own.id)).flatMap((order) => order.flags);
    expect(flags).not.toContain('permission_missing');
    for (const each of [a, c]) {
      await expect(tile(each, own.label)).toContainText('$150.00', { timeout: 40_000 });
      await expect(cell(each, own.label).getByTestId('two-bills')).toHaveCount(0);
    }
  });
});
