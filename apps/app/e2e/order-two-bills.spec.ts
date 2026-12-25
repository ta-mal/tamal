import { randomUUID } from 'node:crypto';
import { type BrowserContext, expect, type Page, test } from './base';
import { addedNoticeGone, leaveOrder } from './helpers';
import {
  add,
  billsOnServer,
  cell,
  makeDish,
  nextPull,
  serverOrders,
  tablet,
  tile,
  unique,
} from './two-tablets';

/**
 * Two tablets open one free table at the same time (#1259): each makes its own bill. The tablet
 * that made the newer one folds it into the older by itself (nothing paid, discounted or split;
 * dishes already sent too, #1271, when the bills were opened within 5 minutes);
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
    // The tile shows $150.00 while the table still has two $75.00 bills: the band is gone only
    // once each tablet has pulled the join the server now holds.
    for (const each of [a, b]) {
      await nextPull(each);
      await expect(tile(each, own.label)).toContainText('$150.00');
      await expect(cell(each, own.label).getByTestId('two-bills')).toHaveCount(0);
    }
  });

  test('both tablets still adding dishes on their bills: the newer folds and its screen follows', async ({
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
    await tile(b, own.label).click();
    await add(b, gringa);
    await a.context().setOffline(false);
    await b.context().setOffline(false);

    // Nobody left the bill and nothing was sent: whichever tablet made the newer bill joins it.
    for (const each of [a, b]) {
      await expect(each.getByTestId('order-total')).toHaveText('$150.00', { timeout: 40_000 });
    }
    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1, dishes: [gringa, taco].sort(), total: 15000 });
    // The screen that followed the dishes keeps working: one more dish from each tablet lands
    // on the bill that stays, and the kitchen gets the whole bill from either.
    await add(a, taco);
    await add(b, gringa);
    for (const each of [a, b]) {
      await expect(each.getByTestId('order-total')).toHaveText('$300.00', { timeout: 40_000 });
    }
    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1, total: 30000 });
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
    // B makes the newer bill and has the join sheet open on it, which holds its own tidy-up.
    await tile(b, own.label).click();
    await add(b, gringa);
    await b.getByRole('button', { name: 'Mover o unir' }).click();
    await b.context().setOffline(false);

    const band = cell(a, own.label).getByTestId('two-bills');
    await expect(band).toContainText(`Mesa ${own.label} tiene 2 cuentas`, { timeout: 40_000 });
    // A made the older bill: the only bill that folds is B's, and a bill is only folded by the
    // tablet that made it (a dish would be copied twice), so A's band has no Unir.
    await expect(band.getByRole('button', { name: 'Unir' })).toHaveCount(0);
    await expect(band).toContainText('La otra tablet las unirá.');
    // B closes the sheet: it joins its bill by itself, and A's floor ends with one bill.
    await b.keyboard.press('Escape');
    await expect(b.getByTestId('order-total')).toHaveText('$150.00', { timeout: 30_000 });
    await expect(band).toHaveCount(0, { timeout: 30_000 });
    await expect(tile(a, own.label)).toContainText('$150.00', { timeout: 30_000 });
    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1, dishes: [gringa, taco].sort(), total: 15000 });
  });

  test('a dish held back from the send pauses the join until it is released', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = ownTable();
    const [taco, gringa, mole] = [unique('Taco'), unique('Gringa'), unique('Mole')];
    await makeDish(page, taco, 7500);
    await makeDish(page, gringa, 7500);
    await makeDish(page, mole, 2500);
    const a = await tablet(browser, baseURL, own, opened);
    const b = await tablet(browser, baseURL, own, opened);
    await b.context().setOffline(true);
    await tile(a, own.label).click();
    await add(a, taco);
    await leaveOrder(a);
    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 20_000 })
      .toMatchObject({ open: 1 });
    // B makes the newer bill with two dishes and holds one back from the send.
    await tile(b, own.label).click();
    await add(b, gringa);
    await add(b, mole);
    // #1491: the lines move up when the "added" notice goes, 5 s after the last dish; a tap on a
    // line's box that spans that moment is lost (CI: the release below, 5.0 s after the mole).
    const hold = b.getByTestId('hold-line').first();
    await addedNoticeGone(b, mole);
    await expect(b.getByTestId('hold-line')).toHaveCount(2);
    await hold.click();
    await expect(hold).toHaveAttribute('aria-checked', 'false');
    await b.context().setOffline(false);

    // B has pulled A's bill (A's band shows) and still has not joined: the held dish's line id
    // would change in a join and the hold would drop without a sign.
    const band = cell(a, own.label).getByTestId('two-bills');
    await expect(band).toContainText(`Mesa ${own.label} tiene 2 cuentas`, { timeout: 40_000 });
    await nextPull(b);
    await expect(b.getByTestId('order-total')).toHaveText('$100.00');
    expect((await billsOnServer(a, own.id)).open).toBe(2);
    // The hold is released: the join goes through and the screen follows the dishes.
    await hold.click();
    await expect(hold).toHaveAttribute('aria-checked', 'true');
    await expect(b.getByTestId('order-total')).toHaveText('$175.00', { timeout: 30_000 });
    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1, dishes: [gringa, mole, taco].sort(), total: 17500 });
  });

  // #1271: both tablets sent their dish before they knew of each other's bill. The newer bill
  // still joins by itself with nobody's PIN (the bills were opened seconds apart, nothing paid,
  // discounted or split), and the server does not hold it for review.
  const noHeldBill = async (page: Page, table: string) => {
    const held = (await serverOrders(page, table)).filter((o) =>
      o.flags.includes('permission_missing'),
    );
    expect(held).toHaveLength(0);
  };

  test('both tablets sent a dish before the join: still one bill, both dishes, nobody held (online)', async ({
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
    await a.getByRole('button', { name: 'Enviar (1)' }).click();
    await leaveOrder(a);
    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 20_000 })
      .toMatchObject({ open: 1 });
    await tile(b, own.label).click();
    await add(b, gringa);
    await b.getByRole('button', { name: 'Enviar (1)' }).click();
    await leaveOrder(b);
    await b.context().setOffline(false);

    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1, dishes: [gringa, taco].sort(), total: 15000 });
    await noHeldBill(a, own.id);
    await expect(tile(a, own.label)).toContainText('$150.00', { timeout: 30_000 });
    await expect(tile(b, own.label)).toContainText('$150.00', { timeout: 30_000 });
  });

  test('both tablets offline sent a dish, then sync: one bill, both dishes, nobody held', async ({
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
    await a.getByRole('button', { name: 'Enviar (1)' }).click();
    await leaveOrder(a);
    await tile(b, own.label).click();
    await add(b, gringa);
    await b.getByRole('button', { name: 'Enviar (1)' }).click();
    await leaveOrder(b);
    await a.context().setOffline(false);
    await b.context().setOffline(false);

    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1, dishes: [gringa, taco].sort(), total: 15000 });
    await noHeldBill(a, own.id);
    for (const each of [a, b]) {
      await nextPull(each);
      await expect(tile(each, own.label)).toContainText('$150.00');
      await expect(cell(each, own.label).getByTestId('two-bills')).toHaveCount(0);
    }
  });
});
