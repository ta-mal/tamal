import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';
import { isPhone, makeReal, openTable, shot, SIZES } from './r7-helpers';
import { addDish, send, ticket } from './ticket-helpers';

/**
 * #1306 (void on a phone) and #1287 (the circle of a dish not sent yet): the void sheet's keypad
 * is whole in the window, and a dish not sent has a box to tick, not a ringed disc that reads as
 * done. Every size.
 */

const sheet = (page: Page) => page.getByRole('dialog', { name: /^Anular / });

/** Where the keypad's last key ends, and how far the sheet's body scrolls. */
async function keypad(page: Page): Promise<{ bottom: number; scroll: number; top: number }> {
  return page.evaluate(() => {
    const keys = [...document.querySelectorAll('.pos-void-pad .pin-key')];
    const last = keys[keys.length - 1]?.getBoundingClientRect();
    const body = document.querySelector('.pos-sheet-body');
    const dialog = document.querySelector('dialog.pos-sheet')?.getBoundingClientRect();
    return {
      bottom: last?.bottom ?? -1,
      top: dialog?.top ?? -1,
      scroll: body === null ? -1 : body.scrollHeight - body.clientHeight,
    };
  });
}

for (const size of SIZES) {
  test.describe(`void and unsent circle at ${size.name}`, () => {
    test('the void keypad is whole and a dish not sent has a box to tick', async ({ page }) => {
      test.setTimeout(120_000);
      const names = await makeReal(page, 2);
      await page.setViewportSize(size);
      const table = await giveOwnTable(page);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Ana', '3333');
      await openTable(page, table);
      await addDish(page, names[0] ?? '', false);
      await addDish(page, names[1] ?? '', false);

      // #1287: the box of a dish not sent is a rounded square with a small tick, not a disc.
      if (isPhone(size)) await page.getByRole('button', { name: /^Ver pedido/ }).click();
      const hold = ticket(page).getByTestId('hold-line').first();
      await expect(hold).toBeVisible();
      await shot(page, 'unsent-box');
      const drawn = await hold.evaluate((el) => {
        const box = getComputedStyle(el, '::before');
        const icon = el.querySelector('.icon')?.getBoundingClientRect();
        return {
          radius: parseFloat(box.borderTopLeftRadius),
          width: parseFloat(box.width),
          icon: icon?.width ?? 0,
        };
      });
      expect(drawn.radius, 'a square box, not a circle').toBeLessThan(drawn.width / 2);
      expect(drawn.width, 'the box is small').toBeLessThanOrEqual(26);
      expect(drawn.icon, 'the tick is small').toBeLessThanOrEqual(16);
      if (isPhone(size)) await page.getByRole('button', { name: 'Cerrar pedido' }).click();

      await send(page);
      if (isPhone(size)) await page.getByRole('button', { name: /^Ver pedido/ }).click();
      const voidButton = ticket(page).getByRole('button', { name: `Anular ${names[0] ?? ''}` });
      // Where a line is picked first, its actions show.
      if (!(await voidButton.isVisible())) {
        await ticket(page)
          .locator('.pos-tline', { hasText: names[0] ?? '' })
          .click();
      }
      await voidButton.click();
      await expect(sheet(page)).toBeVisible();
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))),
      );
      await shot(page, 'void-open');
      const first = await keypad(page);
      // A tall screen shows the sheet whole, the keypad's bottom row too, with no scroll.
      if (size.height >= 800) {
        expect(first.scroll, 'the sheet needs no scroll').toBeLessThanOrEqual(1);
        expect(first.bottom).toBeLessThanOrEqual(size.height);
      }
      await sheet(page).getByRole('radio', { name: 'Se acabó' }).click();
      await sheet(page).getByRole('radio', { name: 'No, no se preparó' }).click();
      // The questions answered, the keypad is in the window, whole, on every screen.
      await expect
        .poll(async () => (await keypad(page)).bottom, { message: 'keypad in view' })
        .toBeLessThanOrEqual(size.height);
      const ready = await keypad(page);
      expect(ready.bottom).toBeGreaterThan(0);
      await shot(page, 'void-ready');
    });
  });
}
