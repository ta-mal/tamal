import { expect, type Page, test } from '@playwright/test';
import { openOrder, tapDish } from './helpers';
import { fullTable } from './r8-helpers';
import { clearSearch, isPhone, shot } from './r7-helpers';
import { ticket } from './ticket-helpers';

/**
 * #1287 item 4, round 9 (and #1439): with a large menu the "added" notice ("Deshacer") hid the
 * bottom row of dishes on a tablet and a phone, and the first line of the order on a short phone.
 * The notice lives in one area at the foot of the menu (or the top of an open sheet's lines); the
 * pane gives that band up, so no dish the waiter is about to tap and no order line is under it,
 * and nothing in the pane moves when it comes or goes.
 */

const SIZES = [
  { name: 'phone-360x640', width: 360, height: 640 },
  { name: 'phone-390x844', width: 390, height: 844 },
  { name: 'tablet-1024x768', width: 1024, height: 768 },
  { name: 'tablet-1280x800', width: 1280, height: 800 },
];

const FACE = '.pos-order .pos-tile .pos-item';

/**
 * The large menu: `count` short-named plain dishes in the first category. They sort after the
 * demo's and the other specs' dishes ("Zz"), so a spec running beside this one sees the same
 * first row it always did. The menu reporter archives them when the test ends.
 */
async function makeFiller(page: Page, count: number): Promise<string> {
  const owner = { Authorization: 'Bearer mock-owner' };
  const categories = await page.request.get('/v1/menu/categories', { headers: owner });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo has no categories.');
  const stamp = Math.random().toString(36).slice(2, 6);
  for (let i = 0; i < count; i += 1) {
    const made = await page.request.post('/v1/menu/items', {
      headers: owner,
      data: { name: `Zz relleno ${stamp} ${String(i + 1)}`, category_id: category.id, price: 6000 },
    });
    expect(made.ok()).toBe(true);
  }
  return stamp;
}

/**
 * The face of one of this test's own dishes (the mock is shared: a dish of another test can be
 * archived or "agotado" by the time of the tap, and the tap then adds nothing).
 */
function own(page: Page, name: string) {
  return page
    .locator('.pos-order .pos-tile', { has: page.locator('.pos-item', { hasText: name }) })
    .locator('.pos-item')
    .first();
}

/** What the notice overlaps: tiles in the menu's window and lines in the sheet's or list's window. */
async function covered(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const toast = document.querySelector('[data-testid="added-toast"] .pos-toast');
    if (toast === null) return ['no notice'];
    const t = toast.getBoundingClientRect();
    const hits = (el: Element, window: DOMRect) => {
      const r = el.getBoundingClientRect();
      const top = Math.max(r.top, window.top);
      const bottom = Math.min(r.bottom, window.bottom);
      const left = Math.max(r.left, window.left);
      const right = Math.min(r.right, window.right);
      return (
        bottom - top > 1 &&
        right - left > 1 &&
        Math.min(bottom, t.bottom) - Math.max(top, t.top) > 1 &&
        Math.min(right, t.right) - Math.max(left, t.left) > 1
      );
    };
    const out: string[] = [];
    const menu = document.querySelector('.pos-order .pos-menu')?.getBoundingClientRect();
    // An open sheet (a phone) lies over the menu: what is under it is not what the waiter sees.
    if (menu !== undefined && document.querySelector('.pos-ticket.is-open') === null) {
      for (const tile of document.querySelectorAll('.pos-order .pos-tile')) {
        if (hits(tile, menu)) out.push(`tile "${tile.textContent.trim().slice(0, 24)}"`);
      }
    }
    // The foot's buttons (Enviar, Cobrar) are never under it either.
    const whole = new DOMRect(0, 0, window.innerWidth, window.innerHeight);
    for (const button of document.querySelectorAll('.pos-ticket-actions button')) {
      if (hits(button, whole)) out.push(`button "${button.textContent.trim().slice(0, 24)}"`);
    }
    const list = document.querySelector('.pos-ticket-scroll')?.getBoundingClientRect();
    if (list !== undefined) {
      for (const line of document.querySelectorAll('.pos-ticket-scroll .pos-tline')) {
        if (hits(line, list)) out.push(`line "${line.textContent.trim().slice(0, 24)}"`);
      }
    }
    return out;
  });
}

/** Where every tile is (top, left): it must not change when the notice comes. */
async function tilePlaces(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('.pos-order .pos-tile')].map((tile) => {
      const r = tile.getBoundingClientRect();
      return `${tile.textContent.trim().slice(0, 16)}@${String(Math.round(r.top))},${String(Math.round(r.left))}`;
    }),
  );
}

/** The menu pane's box and how many dish rows lie whole in it: the notice must not take a band. */
async function paneState(page: Page): Promise<string> {
  return page.evaluate(() => {
    const box = document.querySelector('.pos-order .pos-menu')?.getBoundingClientRect();
    if (box === undefined) return 'no menu';
    const tops = new Set<number>();
    for (const tile of document.querySelectorAll('.pos-order .pos-tile')) {
      const r = tile.getBoundingClientRect();
      if (r.width > 0 && r.top >= box.top && r.bottom <= box.bottom + 1)
        tops.add(Math.round(r.top));
    }
    return `pane ${String(Math.round(box.top))}-${String(Math.round(box.bottom))}, ${String(tops.size)} whole rows`;
  });
}

/** The notice is one row (a tablet's or a phone's band is 44-52 px), and on screen. */
async function noticeBox(page: Page): Promise<{ height: number; inside: boolean }> {
  return page.evaluate(() => {
    const r = document
      .querySelector('[data-testid="added-toast"] .pos-toast')
      ?.getBoundingClientRect();
    if (r === undefined) return { height: 0, inside: false };
    return {
      height: Math.round(r.height),
      inside:
        r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
    };
  });
}

/** A tap on a dish whose face is whole and lowest in the menu's window (the one under a bottom notice). */
async function tapLowestWhole(page: Page, stamp: string): Promise<void> {
  const index = await page.evaluate(
    ([selector = '', mine = '']) => {
      const menu = document.querySelector('.pos-order .pos-menu')?.getBoundingClientRect();
      if (menu === undefined) return -1;
      const faces = [...document.querySelectorAll(selector)];
      let best = -1;
      let bestBottom = -1;
      faces.forEach((face, i) => {
        const r = face.getBoundingClientRect();
        const tile = face.closest('.pos-tile')?.querySelector('button.pos-item') === face;
        if (!tile || r.width === 0 || r.top < menu.top || r.bottom > menu.bottom + 1) return;
        if (!face.textContent.includes(mine)) return;
        if (r.bottom > bestBottom) {
          bestBottom = r.bottom;
          best = i;
        }
      });
      return best;
    },
    [FACE, `Zz relleno ${stamp}`],
  );
  expect(index, 'a whole dish in the menu window').toBeGreaterThanOrEqual(0);
  await tapDish(page.locator(FACE).nth(index));
}

for (const size of SIZES) {
  test.describe(`${size.name}: the Deshacer notice with a large menu (#1287)`, () => {
    test('a tap on the top row and one on the lowest whole row cover no dish and move none', async ({
      page,
    }) => {
      test.setTimeout(180_000);
      // A large menu: more dishes than any window shows (the janitor archives them after).
      const stamp = await makeFiller(page, 36);
      const { names } = await fullTable(page, size, [2, 2]);
      await clearSearch(page);
      await expect.poll(() => page.locator('.pos-order .pos-tile').count()).toBeGreaterThan(20);
      const toast = page.getByTestId('added-toast').locator('.pos-toast');

      // The top row, nothing scrolled.
      await own(page, names[0] ?? '').scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      const before = await tilePlaces(page);
      const pane = await paneState(page);
      await tapDish(own(page, names[0] ?? ''));
      await expect(toast).toBeVisible();
      await shot(page, 'undo-top-row');
      expect(await covered(page), 'after a tap on the top row').toEqual([]);
      expect(await paneState(page), 'the notice took no band off the menu').toBe(pane);
      const box = await noticeBox(page);
      expect(box.height, 'the notice is one row').toBeLessThanOrEqual(52);
      expect(box.inside, 'the notice is on the screen').toBe(true);
      expect(await tilePlaces(page), 'no dish moved when the notice came').toEqual(before);
      await toast.getByRole('button', { name: 'Deshacer' }).click();
      await expect(toast).toHaveCount(0);
      expect(await tilePlaces(page), 'no dish moved when the notice left').toEqual(before);

      // Scrolled so that the test's last own dish is at the foot of the menu: the lowest whole
      // dish, the one a bottom notice used to cover.
      await own(page, `Zz relleno ${stamp} 36`).evaluate((el) => {
        el.scrollIntoView({ block: 'end' });
      });
      await page.waitForTimeout(300);
      const scrolled = await tilePlaces(page);
      const scrolledPane = await paneState(page);
      await tapLowestWhole(page, stamp);
      await expect(toast).toBeVisible();
      await shot(page, 'undo-lowest-row');
      expect(await paneState(page), 'scrolled: the notice took no band').toBe(scrolledPane);
      expect(await covered(page), 'after a tap on the lowest whole row').toEqual([]);
      expect(await tilePlaces(page), 'no dish moved when the notice came (scrolled)').toEqual(
        scrolled,
      );
    });

    if (isPhone(size)) {
      test('the order sheet opened right after adding shows its first line whole', async ({
        page,
      }) => {
        test.setTimeout(180_000);
        await makeFiller(page, 36);
        const { names } = await fullTable(page, size, [2, 2]);
        await clearSearch(page);
        await tapDish(own(page, names[0] ?? ''));
        const toast = page.getByTestId('added-toast').locator('.pos-toast');
        await expect(toast).toBeVisible();
        await openOrder(page);
        await expect(ticket(page).locator('.pos-tline').first()).toBeVisible();
        await shot(page, 'undo-sheet');
        expect(await covered(page), 'sheet opened under the notice').toEqual([]);
        const box = await noticeBox(page);
        expect(box.height, 'the notice is one row').toBeLessThanOrEqual(52);
        expect(box.inside, 'the notice is on the screen').toBe(true);
        // The list's first line (scrolled to the top) lies below the notice, whole.
        const first = await page.evaluate(() => {
          const list = document.querySelector<HTMLElement>('.pos-ticket-scroll');
          if (list === null) return null;
          list.scrollTop = 0;
          const line = list.querySelector('.pos-tline');
          const t = document.querySelector('[data-testid="added-toast"] .pos-toast');
          if (line === null || t === null) return null;
          const l = line.getBoundingClientRect();
          return {
            below: l.top >= t.getBoundingClientRect().bottom - 1,
            inList: l.top >= list.getBoundingClientRect().top - 1,
          };
        });
        expect(first, 'the list has a first line').not.toBeNull();
        expect(first?.below, 'the first line is below the notice').toBe(true);
        expect(first?.inList, 'the first line is whole in the list').toBe(true);
        expect(names.length).toBeGreaterThan(0);
      });
    }
  });
}
