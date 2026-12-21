import { randomUUID } from 'node:crypto';
import { type BrowserContext, expect, test } from '@playwright/test';
import { add, billsOnServer, makeDish, tablet, tile, unique } from './two-tablets';

/**
 * #1283: two tablets open one free table; one bill is folded into the other. Both waiters are
 * told, in words, "Mesa M tenía 2 cuentas: se unieron en una.": the tablet whose bill stayed and
 * the one whose bill went.
 */

const opened: BrowserContext[] = [];

test.describe('two tablets, one table: both waiters are told of the join (#1283)', () => {
  test.setTimeout(120_000);
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
  });

  test('both tablets on their bills: each says the bills were joined', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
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

    // The notice stays 9 seconds: both tablets are watched at the same time.
    await Promise.all(
      [a, b].map(async (each) => {
        // The tablet that joined names the table; the one whose bill stayed says a bill was
        // added to it (the folded bill may have been of another table).
        await expect(each.getByTestId('join-notice')).toContainText(
          new RegExp(
            `Mesa ${own.label} tenía 2 cuentas: se unieron en una\\.|Otra tablet unió una cuenta a esta`,
          ),
          { timeout: 40_000 },
        );
      }),
    );
    for (const each of [a, b]) {
      await expect(each.getByTestId('order-total')).toHaveText('$150.00', { timeout: 40_000 });
    }
    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1 });
  });

  // #1294: a tablet left on the floor, with no bill of the table on its screen, is told too.
  test('a tablet idle on the floor is told when another tablet joined two bills', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const [taco, gringa] = [unique('Taco'), unique('Gringa')];
    await makeDish(page, taco, 7500);
    await makeDish(page, gringa, 7500);
    const a = await tablet(browser, baseURL, own, opened);
    const b = await tablet(browser, baseURL, own, opened);
    await a.context().setOffline(true);
    await b.context().setOffline(true);
    // A opens the table first (its bill is the older, which stays), then goes back to the floor.
    await tile(a, own.label).click();
    await add(a, taco);
    // Leave only once the screen holds the dish, or "back" leaves at once with no question.
    await expect(a.getByTestId('order-total')).toHaveText('$75.00');
    await a.locator('.pos-back-button').click();
    await a.getByRole('button', { name: 'Dejar sin enviar' }).click();
    await expect(tile(a, own.label)).toBeVisible();
    await tile(b, own.label).click();
    await add(b, gringa);
    await a.context().setOffline(false);
    await b.context().setOffline(false);

    // B folds its newer bill into A's; A never leaves the floor.
    await expect(a.getByTestId('join-notice')).toHaveText(
      `Otra tablet unió cuentas de Mesa ${own.label}: revisa la mesa.`,
      { timeout: 40_000 },
    );
    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1 });
  });
});
