import type { Page } from '@playwright/test';
import { expect, test } from './base';
import { enter, keepSalesOnTablet, leaveOrder, pairByLink } from './helpers';
import { clearSearch, dishRows, layoutProblems, makeReal, shot } from './r7-helpers';
import { addDish } from './ticket-helpers';

/**
 * TM-1649: the "¿Para cuándo?" control of a take-out costs the menu no row of dishes. At a phone
 * and a tablet size, an empty take-out (the control there) shows as many whole rows of dishes as
 * an empty quick sale (the same order with no table, and no control), named or not; the control
 * stays one line, inside the order's bar, also with a dish and all the bar's buttons. Each test pairs its own tablet and makes its own dishes.
 */

const SIZES = [
  { name: 'phone-390x844', width: 390, height: 844 },
  { name: 'phone-360x640', width: 360, height: 640 },
  { name: 'tablet-1024x768', width: 1024, height: 768 },
  { name: 'tablet-1280x800', width: 1280, height: 800 },
] as const;

const noTable = (page: Page) => page.getByRole('group', { name: 'Pedido sin mesa' });
const control = (page: Page) => page.getByTestId('pickup-bar');

async function rename(page: Page, who: string): Promise<void> {
  await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
  const box = page.getByRole('textbox', { name: 'Nombre' });
  await expect(box).toBeFocused();
  await box.fill(who);
  await box.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: new RegExp(who) })).toBeVisible();
}

/** The bar's height (and its title's), and the menu's whole rows, once the menu has settled. */
async function measure(
  page: Page,
): Promise<{ rows: number; head: number; title: number; menu: number }> {
  await clearSearch(page);
  const head = await page
    .locator('.pos-order-head')
    .evaluate((el) => Math.round(el.getBoundingClientRect().height));
  const title = await page
    .locator('.pos-order-head')
    .getByRole('heading')
    .first()
    .evaluate((el) => Math.round(el.getBoundingClientRect().height));
  // The menu's box, top to bottom: on a tablet an empty order's rows can round alike either way.
  const menu = await page.locator('.pos-order .pos-menu').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return Math.round(Math.min(r.bottom, window.innerHeight) - r.top);
  });
  return { rows: await dishRows(page), head, title, menu };
}

interface Measure {
  rows: number;
  head: number;
  title: number;
  menu: number;
}

/**
 * The control cost no row of dishes: as many whole rows as the other order, or a menu box as tall.
 * The menu is shared with the run's other tests, which add dishes between two measures; a long
 * name wraps to a taller tile, so the same box can then hold a row fewer of other dishes.
 */
function noRowLost(mine: Measure, other: Measure): boolean {
  return mine.rows >= other.rows || mine.menu >= other.menu - 1;
}

/** One order with no table, empty: its measure unnamed, then named. */
async function open(page: Page, kind: 'Venta rápida' | 'Para llevar', who: string) {
  await noTable(page).getByRole('button', { name: kind }).click();
  await expect(page.getByRole('heading', { name: new RegExp(kind) })).toBeVisible();
  if (kind === 'Para llevar') await expect(control(page)).toBeVisible();
  else await expect(control(page)).toHaveCount(0);
  const bare = await measure(page);
  await rename(page, who);
  const named = await measure(page);
  return { bare, named };
}

for (const size of SIZES) {
  test(`the pickup control costs no row of dishes at ${size.name} (TM-1649)`, async ({ page }) => {
    test.setTimeout(150_000);
    // One dish of its own; the run's janitor (`menu-reporter.ts`) archives it when the test ends.
    const [dish] = await makeReal(page, 1);
    await page.setViewportSize({ width: size.width, height: size.height });
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    const tag = Math.random().toString(36).slice(2, 5);
    // A random tag: a name like "Guadalupe Hernandez wmw" fills the title at 1280 px.
    const who = `Guadalupe Hernandez ${tag}`;

    const quick = await open(page, 'Venta rápida', who);
    await leaveOrder(page);
    const takeout = await open(page, 'Para llevar', who);
    await shot(page, `pickup-rows-${size.name}`);

    const seen = JSON.stringify({ quick, takeout });
    expect(noRowLost(takeout.bare, quick.bare), `rows unnamed: ${seen}`).toBe(true);
    expect(noRowLost(takeout.named, quick.named), `rows named: ${seen}`).toBe(true);
    // The menu is shown at all (how many rows fit depends on the run's shared dishes, above).
    expect(takeout.bare.rows, seen).toBeGreaterThanOrEqual(1);
    expect(takeout.named.rows, seen).toBeGreaterThanOrEqual(1);
    expect(takeout.bare.menu, `menu unnamed: ${seen}`).toBeGreaterThanOrEqual(quick.bare.menu - 1);
    expect(takeout.bare.head, `bar unnamed: ${seen}`).toBeLessThanOrEqual(quick.bare.head + 1);
    // Named: the name is shown whole, in as many lines as it needs (#1306), so a name that just
    // fits beside a quick sale's buttons can take a second line beside the chip. That line is the
    // name's, not the control's: the bar grows by no more than the title did, and the menu loses
    // no more than that line (never a row of dishes, checked above).
    const longer = Math.max(0, takeout.named.title - quick.named.title);
    expect(takeout.named.menu, `menu named: ${seen}`).toBeGreaterThanOrEqual(
      quick.named.menu - 1 - longer,
    );
    expect(takeout.named.head, `bar named: ${seen}`).toBeLessThanOrEqual(
      quick.named.head + 1 + longer,
    );

    // One line, inside the order's bar: nothing in it wraps or is cut, and the name is whole.
    const fits = await page.evaluate(() => {
      const head = document.querySelector('.pos-order-head')?.getBoundingClientRect();
      const box = document.querySelector('[data-testid="pickup-bar"]')?.getBoundingClientRect();
      if (head === undefined || box === undefined) return 'missing';
      return box.top >= head.top - 1 && box.bottom <= head.bottom + 1 ? 'inside' : 'outside';
    });
    expect(fits).toBe('inside');
    expect(await layoutProblems(page, '.pos-order-head')).toEqual([]);
    const title = page.getByRole('heading', { name: new RegExp(who) });
    const cut = await title.evaluate((h) => h.scrollWidth - h.clientWidth);
    expect(cut, 'the name is not cut').toBeLessThanOrEqual(1);

    // Unnamed, with a dish: the bar has every button (Mover o unir, Cancelar) and is still one row.
    // Measured against a quick sale with the same dish, just before: a dish brings the folio (a
    // few px) to either bar, and the menu is shared with the run's other tests, whose dishes (long
    // names wrap to taller tiles) decide how many whole rows fit; only the difference is the
    // control's.
    await leaveOrder(page);
    await noTable(page).getByRole('button', { name: 'Venta rápida' }).click();
    await addDish(page, dish ?? '', false);
    await expect(page.getByTestId('order-total')).toHaveText('$45.00');
    const quickFull = await measure(page);
    await leaveOrder(page);
    await noTable(page).getByRole('button', { name: 'Para llevar' }).click();
    await addDish(page, dish ?? '', false);
    await expect(page.getByTestId('order-total')).toHaveText('$45.00');
    await expect(page.locator('.pos-order-head .pos-cancel-button')).toBeVisible();
    const full = await measure(page);
    await shot(page, `pickup-rows-dish-${size.name}`);
    // Still one row: a second one would add 20 px or more (a few px come with the folio).
    expect(full.head, `bar with a dish: ${JSON.stringify(full)}`).toBeLessThanOrEqual(
      quick.bare.head + 4,
    );
    const both = JSON.stringify({ quickFull, full });
    expect(noRowLost(full, quickFull), `rows with a dish: ${both}`).toBe(true);
    expect(full.menu, `menu with a dish: ${both}`).toBeGreaterThanOrEqual(quickFull.menu - 1);
    expect(await layoutProblems(page, '.pos-order-head')).toEqual([]);
    await leaveOrder(page);
  });
}
