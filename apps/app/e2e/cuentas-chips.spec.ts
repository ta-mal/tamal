import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, openOrder, pairByLink, tapDish } from './helpers';

/**
 * TM-2333 (waiter loop r171): after a split by dish, the Cuentas strip chips are the buttons a
 * waiter taps to say where the next dish goes. At 1024x768 three chips were 66 px wide and all
 * read "Cuenta": the number, "de 3" and "Por cobrar" were cut, so a check was told apart by its
 * amount only. Now every chip shows its number and its amount whole, at any width; the words that
 * do not fit go ("Por cobrar" first, then "de 3"). The mock is shared and never reset: the test
 * sells on a table of its own with dishes of its own, which it removes at the end.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const made: string[] = [];
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const checks = (page: Page) => page.getByRole('region', { name: 'Cuentas' });

async function makeDish(page: Page, name: string, price: number): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
}

/** A table with one dish per check, split por platillo into `count` checks (dish N on check N). */
async function splitByDish(page: Page, count: number): Promise<void> {
  const label = await giveOwnTable(page);
  const dishes: string[] = [];
  for (let n = 0; n < count; n += 1) {
    const name = unique(`Plato${String(n + 1)}`);
    await makeDish(page, name, 7000 + n * 1111);
    dishes.push(name);
  }
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  for (const name of dishes) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  }
  await openOrder(page);
  await page.getByRole('button', { name: 'Dividir cuenta' }).click();
  const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
  await sheet.getByRole('radio', { name: 'Por platillo' }).click();
  for (let n = 2; n < count; n += 1) {
    await sheet.getByRole('button', { name: 'Una parte más' }).click();
  }
  for (const [index, name] of dishes.entries()) {
    await sheet
      .getByRole('radiogroup', { name: new RegExp(`Cuenta de .*${name}`) })
      .getByRole('radio', { name: `Cuenta ${String(index + 1)}` })
      .click();
  }
  await sheet.getByRole('button', { name: 'Dividir', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(checks(page).getByRole('listitem')).toHaveCount(count);
}

interface Chip {
  seq: number;
  /** The chip's box. */
  chip: { x: number; y: number; width: number; height: number };
  /** The name's text with the words the chip drops left out, as drawn. */
  shown: string;
  /** Any of the chip's text wider than its box. */
  cutBy: number;
  /** Where the amount lies, and whether it lies inside the chip. */
  amountInside: boolean;
  debug: string;
}

/** What each chip of the strip draws: its visible words, and whether any of them is cut off. */
async function measure(strip: Locator): Promise<Chip[]> {
  return strip.evaluate((root) => {
    const inside = (a: DOMRect, b: DOMRect) =>
      a.left >= b.left - 1 &&
      a.right <= b.right + 1 &&
      a.top >= b.top - 1 &&
      a.bottom <= b.bottom + 1;
    return [...root.querySelectorAll<HTMLElement>('li .pos-check-pick')].map((chip, index) => {
      const box = chip.getBoundingClientRect();
      const name = chip.querySelector<HTMLElement>('.pos-check-name');
      const state = chip.querySelector<HTMLElement>('.pos-check-state');
      if (name === null || state === null) throw new Error('A chip has no name or amount.');
      // A word the chip hides is clipped to 1 px (screen-reader only) or not displayed.
      let shown = '';
      const walker = document.createTreeWalker(name, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (parent === null) continue;
        const style = getComputedStyle(parent);
        const rect = parent.getBoundingClientRect();
        if (style.display === 'none' || style.visibility === 'hidden' || rect.width <= 2) continue;
        shown += node.textContent ?? '';
      }
      const cut = [chip, name, state].map((el) => el.scrollWidth - el.clientWidth);
      return {
        seq: index + 1,
        chip: { x: box.x, y: box.y, width: box.width, height: box.height },
        shown: shown.trim(),
        cutBy: Math.max(...cut),
        amountInside: inside(state.getBoundingClientRect(), box),
        debug: `strip ${String(Math.round(root.getBoundingClientRect().width))} px, item ${String(Math.round(chip.parentElement?.getBoundingClientRect().width ?? 0))} px`,
      };
    });
  });
}

for (const [width, height] of [
  [1024, 768],
  [1280, 800],
  [390, 844],
] as const) {
  for (const count of [3, 4]) {
    test(`${String(count)} checks at ${String(width)}x${String(height)}: every chip shows its number and its amount whole (TM-2333)`, async ({
      page,
    }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width, height });
      await splitByDish(page, count);
      const strip = checks(page).getByRole('list');
      await expect(strip.locator('.pos-check-pick')).toHaveCount(count);
      const chips = await measure(strip);
      expect(chips).toHaveLength(count);
      for (const chip of chips) {
        // The number is drawn ("Cuenta 1", or "1" at the narrowest), never only the word.
        expect(chip.shown, `chip ${String(chip.seq)} reads "${chip.shown}"`).toMatch(
          new RegExp(`(^|\\s)${String(chip.seq)}(\\s|$)`),
        );
        expect(
          chip.cutBy,
          `chip ${String(chip.seq)} "${chip.shown}" is ${String(Math.round(chip.chip.width))} px wide and cut by ${String(chip.cutBy)} px; ${chip.debug}`,
        ).toBeLessThanOrEqual(1);
        expect(chip.amountInside, `chip ${String(chip.seq)} amount is inside it`).toBe(true);
      }
      // One row: the chips share a top, so none wraps under the others or into the ticket.
      // (A wide screen may start a second row under them: there they are whole, not narrow.)
      const tops = chips.map((chip) => Math.round(chip.chip.y));
      if (width <= 1100) {
        expect(
          Math.max(...tops) - Math.min(...tops),
          'the chips are on one row',
        ).toBeLessThanOrEqual(2);
      }
      // Three checks fit the strip without scrolling at a tablet's width; more scroll sideways.
      if (width >= 1024 && count === 3) {
        const list = await strip.evaluate((el) => el.scrollWidth - el.clientWidth);
        expect(list, 'the strip does not scroll').toBeLessThanOrEqual(1);
      }
    });
  }
}

test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) {
    await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
  }
});
