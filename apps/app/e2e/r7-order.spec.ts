import { expect, test } from '@playwright/test';
import { ordered, SIZES, shot } from './r7-helpers';
import { expectFootWhole, wholeLines } from './ticket-helpers';

/**
 * #1303 (re-hit of #1191 and #1273): after three rounds the order list shows the lines, not the
 * foot. On a tablet the "Ronda" header and 7 lines stay in view with the printer notice up; the
 * buttons of the selected line sit in its own row, and nothing cuts the last line.
 */

const TABLETS = SIZES.filter((s) => s.width > 720);
/** Whole lines wanted with 9 lines on the order and the notice up (design 5.1: 7 or more). */
const WANTED: Record<string, number> = {
  'tablet-1280x800': 7,
  // The bar over both columns costs a 1024 px screen 60 px of lines (#1191): 5, was 3 to 4.
  'tablet-1024x768': 5,
  'portrait-800x1280': 7,
};

for (const size of TABLETS) {
  test(`${size.name}: 9 lines in 3 rounds, no printer: the list keeps its lines`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await ordered(page, size, [5, 2, 2]);
    await shot(page, 'r7-1303-three-rounds');
    // As it lands (the list at its end): the newest line with its buttons, and the whole-check
    // buttons that end the list, lie whole; nothing is cut by the row under it.
    const cut = await page.evaluate(() => {
      const box = document.querySelector('.pos-ticket-scroll')?.getBoundingClientRect();
      if (box === undefined) return 999;
      const parts = [
        document.querySelector('.pos-tline.is-selected'),
        document.querySelector('.pos-order-discount.is-tail'),
      ];
      return Math.max(
        ...parts.map((part) => {
          if (part === null) return 999;
          const r = part.getBoundingClientRect();
          return Math.max(0, r.bottom - box.bottom, box.top - r.top);
        }),
      );
    });
    expect(cut, 'the newest line and the check buttons lie whole in the list').toBeLessThanOrEqual(
      1,
    );
    expect(await wholeLines(page), 'whole lines').toBeGreaterThanOrEqual(WANTED[size.name] ?? 7);
    await expectFootWhole(page);
    expect(await page.locator('.pos-ticket-total').isVisible()).toBe(true);
  });
}
