import { test } from '@playwright/test';
import { openOrder } from './helpers';
import {
  fullTable,
  payUndoReopen,
  PHONES,
  splitAndPay,
  twoRowsInFirstCategory,
} from './r8-helpers';
import { clearSearch, shot, twoRows } from './r7-helpers';
import { split } from './ticket-helpers';

/**
 * #1260 and #1320 on a phone, in the states the round 8 testers were in: the seats' strip on,
 * long dish names, rounds sent with no printer (a notice), then a split in 3 and a part paid.
 * The menu keeps two whole rows of dishes in every one of them (ERMO 2026-12-20, #1317).
 */

for (const size of PHONES) {
  test.describe(`${size.name}: two rows of dishes in every state (#1260, #1320)`, () => {
    test('seats on, two rounds sent, no printer', async ({ page }) => {
      test.setTimeout(120_000);
      await fullTable(page, size, [2, 2]);
      await clearSearch(page);
      await shot(page, 'r8-phone-sent');
      await twoRows(page, 'sent, no printer');
      await twoRowsInFirstCategory(page, 'sent, no printer');
    });

    test('sent, split in 3', async ({ page }) => {
      test.setTimeout(120_000);
      await fullTable(page, size, [2, 2]);
      await openOrder(page);
      await split(page, 3);
      await clearSearch(page);
      await shot(page, 'r8-phone-split');
      await twoRows(page, 'split in 3');
      await twoRowsInFirstCategory(page, 'split in 3');
    });

    test('paid, "Deshacer cobro", the table reopened', async ({ page }) => {
      test.setTimeout(120_000);
      const { label } = await fullTable(page, size, [2, 2]);
      await payUndoReopen(page, label);
      await clearSearch(page);
      await shot(page, 'r8-phone-reopened');
      await twoRows(page, 'reopened check');
    });

    test('sent, split in 3 and a part paid', async ({ page }) => {
      test.setTimeout(120_000);
      await fullTable(page, size, [2, 2]);
      await openOrder(page);
      await splitAndPay(page, 3);
      await shot(page, 'r8-phone-split-paid-raw');
      await clearSearch(page);
      await shot(page, 'r8-phone-split-paid');
      await twoRows(page, 'split in 3, a part paid');
      await twoRowsInFirstCategory(page, 'split in 3, a part paid');
    });
  });
}
