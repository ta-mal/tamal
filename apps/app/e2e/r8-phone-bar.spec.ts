import { expect, test } from '@playwright/test';
import { fullTable, PHONES } from './r8-helpers';
import { clearSearch, shot } from './r7-helpers';
import { ticket } from './ticket-helpers';

/**
 * Round 8 on a phone's bar: #1324 ("Repetir última" is under the collapsed order bar: +1 tap)
 * and #1306 (the category arrow over the third tab, the toast over the menu).
 */

for (const size of PHONES) {
  test.describe(`${size.name}: the bar (#1324, #1306)`, () => {
    test('the category arrow sits beside the tabs, over none of them', async ({ page }) => {
      test.setTimeout(120_000);
      await fullTable(page, size, [2]);
      await clearSearch(page);
      const arrow = page.getByTestId('cats-next');
      await expect(arrow).toBeVisible();
      const over = await page.evaluate(() => {
        const a = document.querySelector('[data-testid="cats-next"]')?.getBoundingClientRect();
        const row = document.querySelector('.pos-cats')?.getBoundingClientRect();
        if (a === undefined || row === undefined) return ['no arrow or no tabs'];
        const out: string[] = [];
        for (const chip of document.querySelectorAll('.pos-cats .pos-chip')) {
          const r = chip.getBoundingClientRect();
          // Only the part of a tab the row shows counts: the rest is scrolled out of sight.
          const left = Math.max(r.left, row.left, a.left);
          const right = Math.min(r.right, row.right, a.right);
          const top = Math.max(r.top, row.top, a.top);
          const bottom = Math.min(r.bottom, row.bottom, a.bottom);
          if (right - left > 1 && bottom - top > 1) out.push(chip.textContent.trim());
        }
        return out;
      });
      expect(over, 'tabs under the arrow').toEqual([]);
    });

    test('a waiter with two sent rounds taps Repetir última with the bar collapsed', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await fullTable(page, size, [2, 2], { waiter: true });
      await shot(page, 'r8-repeat-bar');
      // The seats' chips are whole in the window, the "+" included (it was half outside at 360).
      const chips = await page
        .locator('.pos-seat-row .pos-chip')
        .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right));
      expect(chips.length).toBeGreaterThan(2);
      expect(Math.max(...chips), 'the last seat chip').toBeLessThanOrEqual(size.width - 4);
      // Not under the bar: a button in the foot, whole in the window, that a tap reaches.
      const repeat = page.getByRole('button', { name: /^Repetir última/ });
      await expect(repeat).toBeVisible();
      await expect(repeat).toBeInViewport({ ratio: 1 });
      const reached = await repeat.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return hit !== null && el.contains(hit);
      });
      expect(reached, 'a tap on it lands on it').toBe(true);
      await repeat.click();
      // The last round's two dishes are back as unsent: Enviar (2), no extra tap on the sheet.
      await expect(ticket(page).getByRole('button', { name: 'Enviar (2)' })).toBeVisible();
    });
  });
}
