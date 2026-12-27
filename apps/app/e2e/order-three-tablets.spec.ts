import { randomUUID } from 'node:crypto';
import { type BrowserContext, expect, test } from './base';
import { leaveOrder } from './helpers';
import { add, billsOnServer, makeDish, serverOrders, tablet, tile, unique } from './two-tablets';

/**
 * Three tablets open one free table (#1268). Tablet B folds its bill into A's while tablet C,
 * which had pulled only B's bill, folds its own into B's. C's dishes then reach the server on a
 * bill that is cancelled; C moves them on to the bill B went into, and the table ends with one
 * bill and every dish. Each test has a table and dishes of its own in the shared mock.
 */

const opened: BrowserContext[] = [];
const ownTable = () => ({ id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` });

test.describe('three tablets, one free table (#1268)', () => {
  test.setTimeout(180_000);
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
  });

  test('a bill folded into one that is being folded ends on the bill that stays', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = ownTable();
    const [taco, mole, gringa] = [unique('Taco'), unique('Mole'), unique('Gringa')];
    for (const dish of [taco, mole, gringa]) await makeDish(page, dish, 7500);
    const a = await tablet(browser, baseURL, own, opened);
    const b = await tablet(browser, baseURL, own, opened);
    const c = await tablet(browser, baseURL, own, opened);
    // C may pull but its changes stay on the tablet until we say so.
    let cMaySend = false;
    await c.context().route('**/v1/pos/sync/push', (route) =>
      // "Wait a moment", not a dead network or server: the tablet keeps pulling meanwhile.
      cMaySend
        ? route.continue()
        : route.fulfill({
            status: 429,
            headers: { 'retry-after': '3' },
            contentType: 'application/json',
            // the contract's error body, or the client never reads `retry-after` (#1724)
            body: JSON.stringify({
              error: { code: 'rate_limited', message: 'wait', message_es: 'espera', details: [] },
            }),
          }),
    );
    for (const each of [a, b, c]) await each.context().setOffline(true);

    // Each tablet opens the table in turn, knowing nothing of the others: A's bill is the oldest.
    for (const [each, dish] of [
      [a, taco],
      [b, mole],
      [c, gringa],
    ] as const) {
      await tile(each, own.label).click();
      await add(each, dish);
      await leaveOrder(each);
    }

    // B sends its bill. C pulls it and folds its own into it, but sends nothing.
    await b.context().setOffline(false);
    await expect
      .poll(() => billsOnServer(page, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1, dishes: [mole] });
    await c.context().setOffline(false);
    await expect(tile(c, own.label)).toContainText('$150.00', { timeout: 40_000 });
    await c.context().setOffline(true);

    // A sends its bill, which is older than both: B pulls it and folds into it.
    await a.context().setOffline(false);
    await expect
      .poll(
        async () =>
          (await serverOrders(page, own.id)).some(
            (order) => order.status === 'cancelled' && order.merged_into_order_id !== null,
          ),
        { timeout: 60_000 },
      )
      .toBe(true);
    expect((await billsOnServer(page, own.id)).open).toBe(1);

    // C is back: its dishes sit on B's cancelled bill, so it moves them to A's.
    cMaySend = true;
    await c.context().setOffline(false);
    await expect
      .poll(() => billsOnServer(page, own.id), { timeout: 90_000 })
      .toMatchObject({ open: 1, dishes: [gringa, mole, taco].sort(), total: 22500 });
    const standing = (await serverOrders(page, own.id))
      .filter((order) => order.status === 'cancelled')
      .flatMap((order) => order.lines.filter((line) => !line.void));
    expect(standing).toEqual([]);
    for (const each of [a, b, c]) {
      await expect(tile(each, own.label)).toContainText('$225.00', { timeout: 40_000 });
    }
  });
});
