import { expect, test } from '@playwright/test';
import { fullTable, payUndoReopen, PHONES } from './r8-helpers';

/**
 * TM-1455: "Deshacer cobro" on the Cobrado sheet leaves for Mesas, the table owing the whole check
 * again, whichever of the tablet's database answers comes first: the write that reopens the check
 * or the reads that redraw the order. The two orders are forced here (a delay on only the reads,
 * on only the writes), so the spec never depends on how fast the runner is.
 */

const [phone] = PHONES;
if (phone === undefined) throw new Error('No phone size.');

for (const ops of [['query'], ['batch']] as const) {
  test(`${phone.name}: the undo leaves for Mesas with a slow database (${ops.join()})`, async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const { label } = await fullTable(page, phone, [2, 2], { slow: { ms: 600, ops } });
    // The helper taps the table's tile after the undo: it is there only when the undo left.
    await payUndoReopen(page, label);
    await expect(page.locator('.pos-reopen-band')).toBeVisible();
  });
}
