import { expect, test } from '@playwright/test';
import { fullTable, splitAndPay, TABLETS, wholeLinesWhere } from './r8-helpers';
import { shot } from './r7-helpers';
import { expectFootWhole } from './ticket-helpers';

/**
 * #1303 and #1320, the states the round 8 testers were in: the seats' strip on, long dish names,
 * three rounds, the printer's two notices, then a split with a part paid. The rule (ERMO
 * 2026-12-20, #1273): at least four whole lines in the list in every state, whatever the strips
 * above and the notices below do.
 */

const WANTED = 4;

for (const size of TABLETS) {
  test.describe(`${size.name}: the list keeps ${String(WANTED)} lines (#1303, #1320)`, () => {
    test('seats on, 9 lines in 3 rounds, no printer', async ({ page }) => {
      test.setTimeout(120_000);
      await fullTable(page, size, [5, 2, 2]);
      await shot(page, 'r8-three-rounds');
      const { lines, where } = await wholeLinesWhere(page);
      expect(lines, where).toBeGreaterThanOrEqual(WANTED);
      await expectFootWhole(page);
    });

    test('seats on, sent, split in 3 and one part paid', async ({ page }) => {
      test.setTimeout(120_000);
      await fullTable(page, size, [3, 2]);
      await splitAndPay(page, 3);
      await shot(page, 'r8-split-paid');
      const { lines, where } = await wholeLinesWhere(page);
      expect(lines, where).toBeGreaterThanOrEqual(WANTED);
      await expectFootWhole(page);
    });
  });
}
