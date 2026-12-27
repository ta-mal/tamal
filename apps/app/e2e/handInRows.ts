import { expect, type Locator, type Page } from '@playwright/test';

/**
 * #1754: Caja's "Por entregar" list is the whole location's, not one shift's. It lists every
 * waiter's tips the drawer owes from the business day's orders (#1576, #1632, #1708) and her cash
 * in other open shifts (#1511). The mock is shared and never reset, and specs that push sales leave
 * such tips behind (a takeout's card tip owed to the cashier who opened it, a cash tip a cashier took
 * at a waiter's table). So a spec reads only the row of the waiter it follows, never the list as a
 * whole, and before it measures her row it pays what she was already owed, from its own drawer.
 */

/** The waiter's row in the "Por entregar" list (`within`: the screen, or the close sheet). */
export function handInRow(within: Page | Locator, name: string): Locator {
  // its title, "Por entregar: Ana $137.00" or "Propinas: Ana" (the notes under it run on)
  // (`has` is queried inside the row, so it starts from the page, never from `within`)
  const page = 'goto' in within ? within : within.page();
  const title = page.locator('.cash-what > b', { hasText: new RegExp(`: ${name}( |$)`) });
  return within.getByTestId('cash-handin').filter({ has: title });
}

/**
 * What the row's one tap pays her in tips (card, cash at the register, transfer, other), in
 * centavos: the sum of its tip lines, read before the tap.
 */
export async function tipsOnRow(row: Locator): Promise<number> {
  let sum = 0;
  for (const id of [
    'cash-handin-tips',
    'cash-handin-cash-tips',
    'cash-handin-transfer-tips',
    'cash-handin-other-tips',
  ]) {
    const line = row.getByTestId(id);
    if ((await line.count()) === 0) continue;
    const found = /\$([\d,]+)\.(\d{2})/.exec((await line.textContent()) ?? '');
    if (found === null) throw new Error(`No amount on the row's line ${id}.`);
    sum += Number(`${(found[1] ?? '').replaceAll(',', '')}${found[2] ?? ''}`);
  }
  return sum;
}

/**
 * In Caja, on a shift this test opened: pays what other specs left the waiter (her row, if any),
 * with the row's one tap, so her row then says only what this test adds. Call it once the shift is
 * open and the screen is settled. The location's waiters must collect (`waiters_collect`).
 * TODO: #1778 a tip for her that a pull brings after this call still adds a line to her row.
 */
export async function payWhatSheWasOwed(page: Page, name: string): Promise<void> {
  await expect(page.getByRole('button', { name: 'Cerrar turno' })).toBeVisible();
  const row = handInRow(page, name);
  if ((await row.count()) === 0) return;
  await row.getByRole('button').click();
  await expect(row).toHaveCount(0);
}
