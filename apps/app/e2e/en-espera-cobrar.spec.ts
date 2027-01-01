import { expect, type Page, test } from './base';
import {
  closeSheet,
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  pairByLink,
} from './helpers';
import { makeDishes, OWNER, openOwnTable, ticket, unique } from './r6-helpers';
import { addDish } from './ticket-helpers';

/**
 * #2170 (proposed, recommended default, waiter loop r134): Cobrar on a table with a main held
 * "En espera" asks first and names it with its price. "Quitar y cobrar" takes it off the bill;
 * "Enviar y cobrar" sends it now and charges it. "Cobrar sin enviar" is not offered, and the close
 * sends no late ticket for a table that already left. Its own dishes, table and tablet; what it
 * sells stays on the tablet (`keepSalesOnTablet`).
 */

async function cocina(page: Page): Promise<string> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  if (kitchen === undefined) throw new Error('The demo has no Cocina station.');
  return kitchen.id;
}

/**
 * A printer that records each ticket's station, as the native shell's driver would. Like a real
 * printer it answers a moment after it took the job: the ticket is counted at once, but the send
 * (and Enviar's return to Mesas) lands only on the answer, so no test can read the count as
 * "the send landed" (CI run 52652572627 did, on a slow runner).
 */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { printed: string[]; tamalPrinter: unknown };
    w.printed = [];
    w.tamalPrinter = {
      print: (job: { stationName: string; document?: string }) => {
        // A bill or a receipt names a document; a kitchen ticket does not.
        if (job.document === undefined) w.printed.push(job.stationName);
        return new Promise((done) => {
          setTimeout(() => {
            done({ ok: true });
          }, 300);
        });
      },
    };
  });
}

const kitchenTickets = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { printed: string[] }).printed.filter((s) => s === 'Cocina').length,
  );
const line = (page: Page, name: string) => ticket(page).locator('.pos-tline', { hasText: name });
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });
const total = (page: Page) => page.getByTestId('order-total');

/** Beto (a cashier) on his own table: a $45.00 starter sent and a $45.00 main held, then Cobrar. */
async function heldMainThenCobrar(page: Page): Promise<{ starter: string; main: string }> {
  await page.setViewportSize({ width: 1280, height: 800 });
  const starter = unique('Quesadilla');
  const main = unique('Costilla');
  await makeDishes(page, [starter, main], { station_id: await cocina(page) });
  await plugPrinter(page);
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await openOwnTable(page, label);
  await addDish(page, starter, false);
  await addDish(page, main, false);
  await expect(ticket(page).getByRole('button', { name: 'Enviar (2)' })).toBeVisible();
  const box = ticket(page).getByRole('checkbox', { name: `Enviar ${main}` });
  await box.click();
  await expect(box).toHaveAttribute('aria-checked', 'false');
  await ticket(page)
    .getByRole('button', { name: /Enviar \(1\) · 1 en espera/ })
    .click();
  await expect.poll(() => kitchenTickets(page)).toBe(1);
  // Enviar goes back to Mesas once the printer answered, a moment after the ticket is counted:
  // wait for the floor, then open the table again, settled on its held main.
  await floorDrawn(page);
  await openOwnTable(page, label);
  await expect(line(page, main).getByTestId('line-waiting')).toHaveText('En espera');
  await expect(total(page)).toHaveText('$90.00');
  await ticket(page)
    .getByRole('button', { name: /^Cobrar/ })
    .click();
  return { starter, main };
}

test.describe('Cobrar with a dish "En espera" (#2170)', () => {
  test.setTimeout(120_000);

  test('the question names the held main; "Quitar y cobrar" charges the rest and sends nothing late', async ({
    page,
  }) => {
    const { main } = await heldMainThenCobrar(page);
    const question = page.getByRole('dialog', { name: 'Hay 1 platillo en espera · $45.00' });
    await expect(question).toBeVisible();
    await expect(question.getByRole('button', { name: 'Cobrar sin enviar' })).toHaveCount(0);
    await expect(question.getByRole('button', { name: 'Enviar y cobrar' })).toBeVisible();
    await question.getByRole('button', { name: 'Quitar y cobrar' }).click();
    await expect(pay(page)).toBeVisible();
    await expect(total(page)).toHaveText('$45.00');
    await expect(line(page, main)).toHaveCount(0);
    await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
    await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
    // The close sent no ticket for the main taken off.
    expect(await kitchenTickets(page)).toBe(1);
  });

  test('a split paid to the end on one pay sheet asks before the last part closes the bill', async ({
    page,
  }) => {
    await heldMainThenCobrar(page);
    // Close the question, split in 2: the first part closes nothing and asks as before.
    await closeSheet(page.getByRole('dialog', { name: 'Hay 1 platillo en espera · $45.00' }));
    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    await page
      .getByRole('dialog', { name: 'Dividir cuenta' })
      .getByRole('button', { name: 'Entre 2' })
      .click();
    await page.locator('.pos-pay-button').click();
    const first = page.getByRole('dialog', { name: 'Hay 1 platillo sin enviar' });
    await first.getByRole('button', { name: 'Cobrar sin enviar' }).click();
    await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
    const done = page.getByRole('dialog', { name: 'Cobrado' });
    await done.getByRole('button', { name: 'Cobrar el resto' }).click();
    await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
    // The last part would close the bill with the main held: the question comes back. The paid
    // part keeps the main on its share, so it cannot come off: only "Enviar y cobrar".
    const last = page.getByRole('dialog', { name: 'Hay 1 platillo en espera · $45.00' });
    await expect(last).toBeVisible();
    await expect(last.getByTestId('held-paid')).toHaveText(
      'Ya se pagó en parte: no se puede quitar',
    );
    await expect(last.getByRole('button', { name: 'Quitar y cobrar' })).toHaveCount(0);
    await last.getByRole('button', { name: 'Enviar y cobrar' }).click();
    await expect.poll(() => kitchenTickets(page)).toBe(2);
    await expect(pay(page)).toBeVisible();
    await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
    await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
    expect(await kitchenTickets(page)).toBe(2);
  });

  test('"Enviar y cobrar" sends the held main now and charges it; the close sends nothing more', async ({
    page,
  }) => {
    await heldMainThenCobrar(page);
    const question = page.getByRole('dialog', { name: 'Hay 1 platillo en espera · $45.00' });
    await question.getByRole('button', { name: 'Enviar y cobrar' }).click();
    await expect(pay(page)).toBeVisible();
    await expect(total(page)).toHaveText('$90.00');
    await expect.poll(() => kitchenTickets(page)).toBe(2);
    await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click();
    await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
    expect(await kitchenTickets(page)).toBe(2);
  });
});
