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

    for (const each of [a, b]) {
      await expect(each.getByTestId('order-total')).toHaveText('$150.00', { timeout: 40_000 });
      await expect(each.getByTestId('join-notice')).toContainText(`Mesa ${own.label}`, {
        timeout: 20_000,
      });
    }
    await expect
      .poll(() => billsOnServer(a, own.id), { timeout: 40_000 })
      .toMatchObject({ open: 1 });
    const texts = await Promise.all(
      [a, b].map((each) => each.getByTestId('join-notice').innerText()),
    );
    for (const text of texts) expect(text).toContain(`tenía 2 cuentas: se unieron en una`);
  });
});
