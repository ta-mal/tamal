import { expect, type Page, test } from '@playwright/test';
import { fullTable, payUndoReopen, splitAndPay, TABLETS, wholeLinesWhere } from './r8-helpers';
import { shot } from './r7-helpers';
import { expectFootWhole } from './ticket-helpers';

/**
 * #1303 and #1320, the states the round 8 testers were in: the seats' strip on, long dish names,
 * three rounds, the printer's two notices, then a split with a part paid. The rule (ERMO
 * 2026-12-20, #1273): at least four whole lines in the list in every state, whatever the strips
 * above and the notices below do.
 */

const WANTED = 4;

/** In portrait the order panel is a panel under the menu: it draws over no search and no tab. */
async function expectTicketClearOfMenu(page: Page): Promise<void> {
  const over = await page.evaluate(() => {
    const t = document.querySelector('.pos-ticket')?.getBoundingClientRect();
    if (t === undefined) return ['no ticket'];
    const out: string[] = [];
    for (const sel of ['.pos-search', '.pos-cats-bar']) {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      if (r === undefined || r.width === 0) continue;
      const w = Math.min(r.right, t.right) - Math.max(r.left, t.left);
      const h = Math.min(r.bottom, t.bottom) - Math.max(r.top, t.top);
      if (w > 1 && h > 1) out.push(`${sel} is under the order panel`);
    }
    return out;
  });
  expect(over).toEqual([]);
}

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

    test('seats on, paid, "Deshacer cobro", the table reopened (#1320)', async ({ page }) => {
      test.setTimeout(120_000);
      const { label } = await fullTable(page, size, [3, 2]);
      await payUndoReopen(page, label);
      await shot(page, 'r8-reopened');
      const { lines, where } = await wholeLinesWhere(page);
      expect(lines, where).toBeGreaterThanOrEqual(WANTED);
      await expectFootWhole(page);
      await expectTicketClearOfMenu(page);
    });

    test('seats on, sent, split in 3 and one part paid', async ({ page }) => {
      test.setTimeout(120_000);
      await fullTable(page, size, [3, 2]);
      await splitAndPay(page, 3);
      await shot(page, 'r8-split-paid');
      const { lines, where } = await wholeLinesWhere(page);
      expect(lines, where).toBeGreaterThanOrEqual(WANTED);
      await expectFootWhole(page);
      await expectTicketClearOfMenu(page);
    });
  });
}
