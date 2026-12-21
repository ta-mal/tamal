import { expect, type Page } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, openOrder, openPay, pairByLink } from './helpers';
import { seatsOnThisTablet, SIZES } from './r7-helpers';
import { addDish, checks, send, split, ticket } from './ticket-helpers';

/**
 * Blind round 8, the layout issues (#1303, #1260, #1300, #1320, #1324, #1327, #1306): the states
 * the testers were in, not the tidy ones the round 7 specs built. A tester's tablet had the
 * seats' strip on (a row of "Mesa 1 2 3 4 +" over the lines), real dishes with long names, the
 * printer's two notices after a send, three rounds, a split with a part paid and a reopened
 * check. Every test uses a table and dishes of its own (the mock is shared and never resets).
 */

export { SIZES };
export const TABLETS = SIZES.filter((s) => s.width > 720);
export const PHONES = SIZES.filter((s) => s.width <= 720);
export interface Shape {
  width: number;
  height: number;
}

const OWNER = { Authorization: 'Bearer mock-owner' };

/** Dishes named like the demo's real ones ("Tacos de bistec al pastor (orden de 3)"), made new. */
export async function makeLong(page: Page, count: number, price = 7500): Promise<string[]> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const bar = list.find((s) => s.name === 'Barra');
  if (category === undefined || kitchen === undefined || bar === undefined) {
    throw new Error('The demo has no categories and no Cocina and Barra stations.');
  }
  const stamp = Math.random().toString(36).slice(2, 6);
  const names: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const name = `Tacos de bistec al pastor (orden de 3) ${stamp}${String(i + 1)}`;
    names.push(name);
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: {
        name,
        category_id: category.id,
        price,
        station_id: i % 2 === 0 ? kitchen.id : bar.id,
      },
    });
    expect(made.ok()).toBe(true);
  }
  return names;
}

/**
 * Beto's tablet on a table of its own, the location using seats, `rounds` of long-named dishes
 * each sent with its own Enviar (a tablet with no printer says so after every one). The table's
 * label and the dishes' names come back.
 */
export async function fullTable(
  page: Page,
  size: Shape,
  rounds: readonly number[],
  options: { seats?: boolean; waiter?: boolean } = {},
): Promise<{ label: string; names: string[] }> {
  const total = rounds.reduce((a, b) => a + b, 0);
  const names = await makeLong(page, total);
  await page.setViewportSize(size);
  await seatsOnThisTablet(page, options.seats ?? true);
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  // Beto is a cashier (Cobrar); Ana is a waiter.
  if (options.waiter === true) await enter(page, 'Ana', '3333');
  else await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  let at = 0;
  for (const count of rounds) {
    for (const name of names.slice(at, at + count)) await addDish(page, name, false);
    at += count;
    await send(page);
  }
  await expect(ticket(page).locator('.pos-tline')).toHaveCount(total);
  return { label, names };
}

/**
 * Whole lines in the list's window AS THE WAITER SEES IT: the list is not reset to its top (it
 * lands on its end, the newest line with its buttons), unlike `wholeLines` of the older specs,
 * which passed while a tester saw two lines. Says where the room went when it is asked.
 */
export async function wholeLinesWhere(page: Page): Promise<{ lines: number; where: string }> {
  return page.evaluate(() => {
    const box = document.querySelector('.pos-ticket-scroll');
    if (box === null) return { lines: 0, where: 'no .pos-ticket-scroll' };
    const view = box.getBoundingClientRect();
    const lines = [...box.querySelectorAll('.pos-tline:not(.is-voided)')].filter((line) => {
      const r = line.getBoundingClientRect();
      return r.top >= view.top - 1 && r.bottom <= view.bottom + 1;
    }).length;
    const parts: string[] = [];
    for (const sel of [
      '.pos-ticket',
      '.pos-ticket-head',
      '.pos-ticket-scroll',
      '.pos-ticket-foot',
      '.pos-send-note',
      '.pos-order-strips',
      '.pos-seat-strip',
    ]) {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      parts.push(`${sel} ${r === undefined ? 'none' : String(Math.round(r.height))}`);
    }
    return { lines, where: parts.join(', ') };
  });
}

/**
 * The whole check paid in cash, "Deshacer cobro" tapped on the notice and the table opened again:
 * the order screen with the yellow "Cuenta reabierta" band and the payment under it (#1320).
 */
export async function payUndoReopen(page: Page, label: string): Promise<void> {
  await openOrder(page);
  await openPay(page, page.locator('.pos-pay-button'));
  const sheet = page.getByRole('dialog', { name: 'Cobrar' });
  await sheet.getByRole('button', { name: 'Exacto', exact: true }).click();
  // With no printer the "Cobrado" sheet stays up and carries the button.
  const done = page.getByRole('dialog', { name: 'Cobrado' });
  await done.getByRole('button', { name: 'Deshacer cobro' }).click();
  await expect(done).toBeHidden();
  // The undo leaves for Mesas, the table owing the whole check again: open it.
  const table = page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: label }),
  });
  await table.click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  await expect(page.locator('.pos-reopen-band')).toBeVisible();
}

/** The check split in `parts` and one part paid in cash. */
export async function splitAndPay(page: Page, parts: number): Promise<void> {
  await split(page, parts);
  await openPay(page, page.locator('.pos-pay-button'));
  const sheet = page.getByRole('dialog', { name: 'Cobrar' });
  await sheet.getByRole('button', { name: /Exacto/ }).click();
  // "Cobrado" stays up until "Listo": the testers closed it and saw the order underneath.
  const done = page.getByRole('dialog', { name: 'Cobrado' });
  await done.getByRole('button', { name: 'Listo' }).click();
  await expect(done).toBeHidden();
  // The payments are in the order's sheet on a phone with parts up: the part says it is paid.
  await expect(checks(page)).toContainText('Pagada');
}
