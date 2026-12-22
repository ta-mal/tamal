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

/** The face of the first dish with no options: one tap adds it (a dish with required options opens its sheet). */
const plainFace = (page: Page) =>
  page.locator('.pos-order .pos-tile:not(:has(.pos-item-hint)) .pos-item').first();

/**
 * One tap on that face. A pointer press held for 500 ms is a long press ("Marcar agotado" and a
 * manager's PIN, no dish added), and on a loaded CI runner a mouse click's press-to-release gap
 * went past it (main CI, Firefox, TM-1337: the dialog was open and no notice came). The keyboard's
 * Enter is the same button's click with no press to time.
 */
const tapFace = (page: Page) => plainFace(page).press('Enter');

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
    await fullTable(page, size, [2, 2]);
    await clearSearch(page);
    await tapFace(page);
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
    await fullTable(page, size, [2, 2]);
    await clearSearch(page);
    // A face tap: the first dish of the category is added, "Deshacer" is offered.
    await tapFace(page);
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
