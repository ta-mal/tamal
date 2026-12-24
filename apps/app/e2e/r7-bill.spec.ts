import { expect, type Page, test } from '@playwright/test';
import { isPhone, ordered, SIZES, shot } from './r7-helpers';
import { ticket } from './ticket-helpers';

/**
 * #1304 (design 6.2, ERMO 2026-12-19): the bill on screen is readable whole: its total, what was
 * paid and what is left never sit under the foot or off the screen, whatever the number of lines,
 * and the tips are in view on a tablet. Every dish and table here is the test's own.
 */

async function openBill(page: Page): Promise<void> {
  await ticket(page).getByRole('button', { name: 'Cuenta', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Cuenta', exact: true })).toBeVisible();
  // The tip lines come in after the sheet opens: the app reads the tip presets from the tablet's
  // database (BillSheet) and draws them when that read ends, which on a loaded runner is later
  // than the sheet itself (#1343). Measure only after they are drawn.
  await expect(page.getByTestId('bill-tips')).toBeAttached({ timeout: 15_000 });
  // The sheet slides up (220 ms): measure it where it stays.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
}

/** A box lies inside the window and above the sheet's foot (what the foot would cover). */
async function expectClear(page: Page, testId: string): Promise<void> {
  const geometry = await page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    const foot = document.querySelector('.pos-sheet[open] .pos-sheet-foot');
    if (el === null || foot === null) return null;
    const r = el.getBoundingClientRect();
    return {
      top: r.top,
      bottom: r.bottom,
      footTop: foot.getBoundingClientRect().top,
      view: window.innerHeight,
    };
  }, testId);
  expect(geometry, `${testId} and the foot exist`).not.toBeNull();
  if (geometry === null) return;
  expect(geometry.top, `${testId} starts in the window`).toBeGreaterThanOrEqual(0);
  expect(geometry.bottom, `${testId} ends above the foot`).toBeLessThanOrEqual(
    geometry.footTop + 1,
  );
}

for (const size of SIZES) {
  test(`${size.name}: a 9-line bill shows its total and its tips whole`, async ({ page }) => {
    test.setTimeout(120_000);
    await ordered(page, size, [5, 2, 2]);
    await openBill(page);
    await shot(page, 'r7-1304-bill-9-lines');
    await expectClear(page, 'bill-total');
    if (!isPhone(size)) await expectClear(page, 'bill-tips');
    await expect(page.getByTestId('bill-total')).toHaveText('$405.00');
  });
}
