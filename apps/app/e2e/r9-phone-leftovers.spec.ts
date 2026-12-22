import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';
import { fullTable, PHONES, TABLETS, wholeLinesWhere } from './r8-helpers';
import { makeReal, openTable, seatsOnThisTablet, shot, twoRows } from './r7-helpers';
import { addDish, send, ticket } from './ticket-helpers';

/**
 * #1306 leftovers (round 8) and the phone order sheet's lines: on every phone an empty order says
 * "Pedido vacío" and shows its total, the void sheet keeps the count in view over the keypad, and
 * the open order sheet shows at least four whole lines after three rounds. Every test uses a table
 * and dishes of its own (the mock is shared and never resets).
 */

const WANTED = 4;

for (const size of PHONES) {
  test.describe(`${size.name}: phone leftovers (#1306)`, () => {
    test('an empty order says so and shows its total, and keeps two rows of dishes', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await makeReal(page, 2);
      await page.setViewportSize(size);
      await seatsOnThisTablet(page, true);
      const table = await giveOwnTable(page);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Ana', '3333');
      await openTable(page, table);
      const bar = page.getByTestId('order-bar-empty');
      await expect(bar).toBeVisible();
      await expect(bar).toContainText('Pedido vacío');
      await expect(page.getByTestId('order-bar-amount')).toHaveText('$0.00');
      await expect(bar).toBeInViewport({ ratio: 1 });
      await shot(page, 'empty-panel');
      await twoRows(page, 'empty order');
    });

    test('the void sheet shows how many are voided over the keypad', async ({ page }) => {
      test.setTimeout(120_000);
      // Two dishes (a kitchen's and a bar's, as `send` expects); the first is tapped twice: one
      // line of two.
      const [name, other] = await makeReal(page, 2);
      await page.setViewportSize(size);
      const table = await giveOwnTable(page);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Ana', '3333');
      await openTable(page, table);
      await addDish(page, name ?? '', false);
      await addDish(page, name ?? '', false);
      await addDish(page, other ?? '', false);
      await send(page);
      await page.getByRole('button', { name: /^Ver pedido/ }).click();
      const voidButton = ticket(page).getByRole('button', { name: `Anular ${name ?? ''}` });
      // The newest line (the other dish) is the selected one: this older line's buttons wait for
      // a tap on the line, then Anular shows.
      await ticket(page)
        .locator('.pos-tline-main', { hasText: name ?? '' })
        .first()
        .click();
      await expect(voidButton).toBeVisible();
      await voidButton.click();
      const sheet = page.getByRole('dialog', { name: /^Anular / });
      await expect(sheet).toBeVisible();
      await sheet.getByRole('radio', { name: 'Se acabó' }).click();
      await sheet.getByRole('radio', { name: 'No, no se preparó' }).click();
      await sheet.getByRole('button', { name: '1', exact: true }).click();
      await sheet.getByRole('button', { name: '2', exact: true }).click();
      const count = page.getByTestId('void-count');
      await expect(count).toHaveText('Se anulan 1 de 2');
      await expect(count).toBeInViewport({ ratio: 1 });
      const last = sheet.locator('.pos-void-pad .pin-key').last();
      await expect(last).toBeInViewport({ ratio: 1 });
      await shot(page, 'void-typing');
    });

    test('the open order sheet shows four whole lines after three rounds', async ({ page }) => {
      test.setTimeout(120_000);
      await fullTable(page, size, [3, 2, 2], { waiter: true });
      await page.getByRole('button', { name: /^Ver pedido/ }).click();
      await expect(page.getByRole('button', { name: 'Cerrar pedido' })).toBeVisible();
      await shot(page, 'sheet-lines');
      await expect
        .poll(async () => (await wholeLinesWhere(page)).lines, { message: 'whole lines' })
        .toBeGreaterThanOrEqual(WANTED);
    });
  });
}

/** The tablets have no phone bar: the empty total shows in the ticket as ever. */
async function emptyTicketTotal(page: Page): Promise<string> {
  return (await page.getByTestId('order-total').textContent()) ?? '';
}

for (const size of TABLETS) {
  test(`${size.name}: an empty order on a tablet keeps its total and shows no phone bar`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await makeReal(page, 1);
    await page.setViewportSize(size);
    const table = await giveOwnTable(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await openTable(page, table);
    await expect(page.getByTestId('order-bar-empty')).toBeHidden();
    expect(await emptyTicketTotal(page)).toBe('$0.00');
  });
}
