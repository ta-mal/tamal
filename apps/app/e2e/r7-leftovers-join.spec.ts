import { randomUUID } from 'node:crypto';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { SIZES } from './r7-helpers';
import { add, billsOnServer, makeDish, tablet, tile, unique } from './two-tablets';

/**
 * #1306 (the join notice of #1283 and #1294): "Otra tablet unió cuentas de Mesa M: revisa la
 * mesa." shows for 9 seconds over the floor and takes no row from it: the tables do not move, and
 * two whole rows of tables are in view with the notice up, at every size.
 */

const opened: BrowserContext[] = [];

/** The distinct rows of tiles that lie whole in the window, and where the first tile is. */
async function floorNow(page: Page): Promise<{ rows: number; top: number }> {
  return page.evaluate(() => {
    const tops = new Set<number>();
    let first = Infinity;
    // A phone's tab bar lies over the bottom of the window: the panel ends where it begins.
    const tabs = document.querySelector('.tabbar')?.getBoundingClientRect();
    const bottom = tabs !== undefined && tabs.height > 0 ? tabs.top : window.innerHeight;
    for (const el of document.querySelectorAll('.pos-table')) {
      const r = el.getBoundingClientRect();
      first = Math.min(first, Math.round(r.top));
      if (r.width > 0 && r.top >= 0 && r.bottom <= bottom + 1) tops.add(Math.round(r.top));
    }
    return { rows: tops.size, top: first };
  });
}

test.describe('the join notice takes no row from the floor (#1306)', () => {
  test.setTimeout(150_000);
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
  });

  for (const size of SIZES) {
    test(`${size.name}: tables keep their place and two rows show while the notice is up`, async ({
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
      await a.setViewportSize(size);
      await a.context().setOffline(true);
      await b.context().setOffline(true);
      await tile(a, own.label).click();
      await add(a, taco);
      await expect(a.getByTestId('order-total')).toHaveText('$75.00');
      await a.locator('.pos-back-button').click();
      await a.getByRole('button', { name: 'Dejar sin enviar' }).click();
      await expect(tile(a, own.label)).toBeVisible();
      await tile(b, own.label).click();
      await add(b, gringa);
      await a.context().setOffline(false);
      await b.context().setOffline(false);

      const notice = a.getByTestId('join-notice');
      await expect(notice).toBeVisible({ timeout: 40_000 });
      const during = await floorNow(a);
      const shotDir = process.env.TAMAL_SHOTS;
      if (shotDir !== undefined) {
        const tag = process.env.TAMAL_SHOT_TAG ?? 'after';
        await a.screenshot({
          path: `${shotDir}/${tag}-${String(size.width)}x${String(size.height)}-join-notice.png`,
        });
      }
      expect(during.rows, 'rows of tables in view with the notice').toBeGreaterThanOrEqual(2);
      const box = await notice.evaluate((el) => {
        const s = getComputedStyle(el);
        return { position: s.position, events: s.pointerEvents };
      });
      expect(box.position).toBe('fixed');
      expect(box.events).toBe('none');
      // Nine seconds on, it goes: the tables are where they were with it up (no row came back).
      await expect(notice).toBeHidden({ timeout: 20_000 });
      const after = await floorNow(a);
      expect(during.top, 'the tables did not move up when the notice went').toBe(after.top);
      await expect
        .poll(() => billsOnServer(a, own.id), { timeout: 40_000 })
        .toMatchObject({ open: 1 });
    });
  }
});
