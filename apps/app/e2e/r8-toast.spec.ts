import { expect, type Page, test } from '@playwright/test';
import { openOrder } from './helpers';
import { fullTable } from './r8-helpers';
import { clearSearch, isPhone, shot, SIZES } from './r7-helpers';
import { ticket } from './ticket-helpers';

/**
 * #1306 and #1287 item 4, round 8: the "added" notice ("Se repitió 2. Deshacer", "Taco + queso")
 * lay over the lower menu row and, on an open sheet, over its first line, on every size. It now
 * lies over nothing: the pane or the sheet's list gives up the band the notice takes.
 */

/**
 * One tap on the face of a dish of this test's own (it has no options, so one tap adds it). The
 * mock's menu is shared with the specs running beside this one: the first plain dish on screen
 * can be one of theirs, marked "agotado" or deleted by then, and a tap on it says "Ese platillo
 * está agotado" and adds nothing (main CI, TM-1337). If the category on screen is not the one
 * that holds the test's dishes, the first real category is opened.
 *
 * The tap is the keyboard's Enter: a mouse press held for 500 ms is a long press ("Marcar
 * agotado" and a manager's PIN), and on a loaded CI runner a click's press-to-release gap went
 * past it. Enter is the same button's click with no press to time.
 */
async function tapFace(page: Page, dish: string): Promise<void> {
  const face = page
    .locator('.pos-order .pos-tile', { has: page.locator('.pos-item', { hasText: dish }) })
    .locator('.pos-item');
  if ((await face.count()) === 0) {
    await page.locator('.pos-cats .pos-chip:not([data-tab="top"])').first().click();
  }
  await face.press('Enter');
}

/** What the notice overlaps: dishes in the menu's window and lines in the sheet's or list's window. */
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
    const list = document.querySelector('.pos-ticket-scroll')?.getBoundingClientRect();
    if (list !== undefined) {
      for (const line of document.querySelectorAll('.pos-ticket-scroll .pos-tline')) {
        if (hits(line, list)) out.push(`line "${line.textContent.trim().slice(0, 24)}"`);
      }
    }
    return out;
  });
}

for (const size of SIZES.filter(isPhone)) {
  test(`${size.name}: the sheet opened while the notice is up, then closed, leaves no gap or cover`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const { names } = await fullTable(page, size, [2, 2]);
    await clearSearch(page);
    await tapFace(page, names[0] ?? '');
    await expect(page.getByTestId('added-toast').locator('.pos-toast')).toBeVisible();
    await openOrder(page);
    expect(await covered(page), 'sheet opened under the notice').toEqual([]);
    // Closing the sheet hands the band back to the menu: the lines keep no margin.
    await page.keyboard.press('Escape');
    const margin = await page.evaluate(
      () => document.querySelector<HTMLElement>('.pos-ticket-scroll')?.style.marginTop ?? '',
    );
    expect(margin, 'the lines of the closed sheet keep no margin').toBe('');
  });
}

for (const size of SIZES) {
  test(`${size.name}: the notice after a dish tap and after Repetir última lies over nothing`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const { names } = await fullTable(page, size, [2, 2]);
    await clearSearch(page);
    // A face tap: a dish of the test's own is added, "Deshacer" is offered.
    await tapFace(page, names[0] ?? '');
    await expect(page.getByTestId('added-toast').locator('.pos-toast')).toBeVisible();
    await shot(page, 'r8-toast-face');
    expect(await covered(page), 'after a dish tap').toEqual([]);
    // Repetir última, from the open sheet on a phone (the head's button is there).
    await page.getByTestId('added-toast').getByRole('button', { name: 'Deshacer' }).click();
    if (isPhone(size)) await openOrder(page);
    await ticket(page)
      .getByRole('button', { name: /^Repetir última/ })
      .first()
      .click();
    await expect(page.getByTestId('added-toast').locator('.pos-toast')).toBeVisible();
    await shot(page, 'r8-toast-repeat');
    expect(await covered(page), 'after Repetir última').toEqual([]);
  });
}
