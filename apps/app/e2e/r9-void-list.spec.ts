import { expect, type Page, test } from '@playwright/test';
import { typePin } from './helpers';
import { fullTable, PHONES, TABLETS, wholeLinesWhere } from './r8-helpers';
import { openTable, shot } from './r7-helpers';
import { ticket } from './ticket-helpers';

/**
 * #1430: an order with a void keeps its list. The voided dish waits behind one line ("1 anulado",
 * a tap opens who and why) and the reprint buttons share one "Reimprimir" button, so the lines
 * still get the room: at least 4 on a 1024x768 tablet, 5 on 1280x800, 4 on the phones' open order.
 * Every test uses a table and dishes of its own (the mock is shared and never resets).
 */

const WANTED: Record<string, number> = {
  'tablet-1280x800': 5,
  'tablet-1024x768': 4,
};

/** Void the first dish of the table with the manager's PIN (Marisol, 1111). */
async function voidFirst(page: Page, name: string): Promise<void> {
  const line = ticket(page).locator('.pos-tline', { hasText: name }).first();
  const button = ticket(page).getByRole('button', { name: `Anular ${name}` });
  if (!(await button.isVisible())) await line.locator('.pos-tline-main').first().click();
  await button.click();
  const sheet = page.getByRole('dialog', { name: /^Anular / });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('radio', { name: 'Se capturó mal' }).click();
  await sheet.getByRole('radio', { name: 'No, no se preparó' }).click();
  await typePin(page, '1111');
  await expect(sheet).toHaveCount(0);
  await expect(ticket(page).getByTestId('voided-toggle')).toContainText('1 anulado');
}

for (const size of [...TABLETS, ...PHONES]) {
  const phone = size.width <= 720;
  test.describe(`${size.name}: an order with a void keeps its lines (#1430)`, () => {
    test('9 items in 3 rounds, one voided', async ({ page }) => {
      test.setTimeout(150_000);
      const { names, label } = await fullTable(page, size, [4, 3, 2], { waiter: true });
      if (phone) await page.getByRole('button', { name: /^Ver pedido/ }).click();
      await voidFirst(page, names[0] ?? '');
      // Back to the floor and into the table again: the printer notice of the send is gone and
      // the copies of the kitchen's, the bar's and the cancellation's tickets are buttons (the
      // state of the tester's Mesa 4).
      if (phone) await page.getByRole('button', { name: 'Cerrar pedido' }).click();
      await page.locator('.pos-back-button').click();
      await openTable(page, label);
      if (phone) await page.getByRole('button', { name: /^Ver pedido/ }).click();
      await expect(ticket(page).getByTestId('voided-toggle')).toBeVisible();
      await shot(page, 'r9-void-list');
      const wanted = WANTED[size.name] ?? 4;
      await expect
        .poll(async () => (await wholeLinesWhere(page)).lines, { message: 'whole lines' })
        .toBeGreaterThanOrEqual(wanted);
      const now = await wholeLinesWhere(page);
      expect(now.lines, now.where).toBeGreaterThanOrEqual(wanted);

      // The void is one line until it is opened, and then it says who and why.
      const summary = ticket(page).getByTestId('voided-toggle');
      await expect(summary).toContainText('1 anulado');
      await expect(ticket(page).locator('.is-voided')).toBeHidden();
      await summary.click();
      await expect(ticket(page).locator('.is-voided')).toContainText(
        'Anuló Ana · Autorizó Marisol',
      );
      // One "Reimprimir" button, not one per station and the void's.
      await expect(ticket(page).getByTestId('reprint-menu')).toBeVisible();
    });
  });
}
