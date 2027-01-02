import type { Page } from '@playwright/test';
import { expect, test } from './base';
import { backToTable, enter, giveOwnTable, pairByLink, tapDish } from './helpers';
import { addDish, makeDishes, menu, plugPrinter, ticket, unique } from './r8-logic-helpers';
import { voidedRows } from './ticket-helpers';

/**
 * #2049 (proposed, recommended default "anulacion-rapida"): a waiter rings the wrong drink,
 * sends it and takes it back seconds later with "Cambiar por otro": no PIN pad, the wrong one
 * shows voided "sin PIN", the menu opens at its category and the right one goes out. Against the
 * shared mock; the dishes, the table and the tablet are this test's own.
 */
test('"Cambiar por otro" takes back a fresh dish with no PIN and rings the right one', async ({
  page,
}) => {
  const wrong = unique('Victoria');
  const right = unique('Corona');
  await makeDishes(page, { [wrong]: 4500, [right]: 4500 });
  await plugPrinter(page);
  // The tablet pushes (no `keepSalesOnTablet`): the server takes a quick void only after it
  // stored the send, and a tablet that cannot push gets today's PIN flow instead.
  const label = await giveOwnTable(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page.locator('.pos-table', { hasText: label }).click();
  await addDish(page, wrong);
  await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
  await backToTable(page);
  await expect(ticket(page).getByText('Todo enviado')).toBeVisible();

  await ticket(page)
    .getByRole('button', { name: `Cambiar ${wrong} por otro` })
    .click();
  // No PIN pad and no void sheet at all: the swap is one tap.
  await expect(page.getByRole('dialog', { name: /^Anular / })).toHaveCount(0);
  await expect(page.locator('.pin-key')).toHaveCount(0);

  // The menu is back on the dish's category, search empty: the right drink is one tap.
  await expect(menu(page).getByRole('searchbox', { name: 'Buscar en el menú' })).toHaveValue('');
  await tapDish(menu(page).getByRole('button', { name: new RegExp(right) }));
  await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
  await backToTable(page);
  await expect(ticket(page).getByText('Todo enviado')).toBeVisible();

  const rows = await voidedRows(page);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(wrong);
  await expect(rows.first()).toContainText('sin PIN (menos de 90 s)');
  await expect(rows.first()).toContainText('Se capturó mal');
  await expect(page.locator('.pin-key')).toHaveCount(0);

  // The server took it as a quick void: stored voided, and the bill is not held for a manager.
  await expect
    .poll(async () => {
      const held = await serverOrderWith(page, wrong);
      const line = held?.lines.find((l) => l.name === wrong);
      if (held === undefined || line?.void == null) return 'not yet';
      return held.flags.includes('permission_missing') ? 'held' : 'quick';
    })
    .toBe('quick');
});

const LOCATION = '705e8e51-376b-5785-adbb-405eff4e2a22';

interface PulledOrder {
  flags: string[];
  lines: { name: string; void: unknown }[];
}

/** The order the server holds with a dish named `name`, read the way a tablet pulls changes. */
async function serverOrderWith(page: Page, name: string): Promise<PulledOrder | undefined> {
  let found: PulledOrder | undefined;
  let cursor = '0';
  for (let pages = 0; pages < 1000; pages += 1) {
    const answer = await page.request.get(
      `/v1/pos/sync/pull?location_id=${LOCATION}&cursor=${cursor}&limit=500`,
    );
    const body = (await answer.json()) as {
      changes: { orders: PulledOrder[] };
      cursor: string;
      has_more: boolean;
    };
    found = body.changes.orders.find((o) => o.lines.some((l) => l.name === name)) ?? found;
    if (!body.has_more) return found;
    cursor = body.cursor;
  }
  return found;
}
