import { expect, test } from './base';
import { openPay } from './helpers';
import { fullTable, PHONES } from './r8-helpers';

/**
 * TM-1549: "Listo" on the Cobrado sheet of a bill that just closed leaves for Mesas, whichever of
 * the tablet's database answers comes first: the write that closes the bill or the reads that
 * redraw the order. When the sheet had the close and the screen under it did not yet, "Listo"
 * only closed the sheet: the screen then read the close, drew the closed bill with a second
 * "Listo" and printed the receipt again (a CI Firefox run never found its closed check on Mesas).
 * The two orders are forced here, so the spec never depends on how fast the runner is.
 */

const [phone] = PHONES;
if (phone === undefined) throw new Error('No phone size.');

for (const ops of [['query'], ['batch']] as const) {
  test(`${phone.name}: Listo leaves for Mesas with a slow database (${ops.join()})`, async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const { label } = await fullTable(page, phone, [2], { slow: { ms: 600, ops } });
    await openPay(page, page.locator('.pos-pay-button'));
    await page
      .getByRole('dialog', { name: 'Cobrar' })
      .getByRole('button', { name: 'Exacto', exact: true })
      .click();
    await page
      .getByRole('dialog', { name: 'Cobrado' })
      .getByRole('button', { name: 'Listo', exact: true })
      .click();
    // On Mesas: the table's tile is there, the order and its second "Listo" are not.
    await expect(
      page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Listo', exact: true })).toHaveCount(0);
  });
}
