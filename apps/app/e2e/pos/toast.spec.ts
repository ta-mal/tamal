import { es } from '../../src/strings';
import { expect, SIZE_NAMES, SIZES, test } from '../fixtures';
import { addPrinter, fakeDesktopShell, openPrinters, printerCard } from '../printers/shell';
import { coveredByToast, openFloor, openTable, table } from './pos';

/**
 * Where a message appears. A toast never covers the navigation, the bar at the top of a
 * screen or a bar of main actions, at any size: it appears in the place the screen offers
 * for it (`ui/ToastSlot.tsx`). Checked on the box of the toast itself.
 */

const SMALLEST = { width: 320, height: 568 };

for (const [name, viewport] of [
  ...SIZE_NAMES.map((size) => [size, SIZES[size]] as const),
  ['the smallest phone', SMALLEST] as const,
]) {
  test.describe(`${name} (${viewport.width}x${viewport.height})`, () => {
    test.use({ viewport });

    test('the floor: a message covers no navigation, title or action', async ({ page }) => {
      await openFloor(page);
      await openTable(page, '3', 2);
      await page.getByRole('button', { name: es.pos.orderStub.backToFloor }).first().click();
      await expect(page.locator('.toast')).toContainText(es.pos.floor.freed('Mesa 3'));
      expect(await coveredByToast(page)).toEqual([]);
      await expect(table(page, '3')).toContainText(es.pos.stage.free);
    });

    test('another screen of the frame: the same', async ({ page }) => {
      await fakeDesktopShell(page, [{ address: '192.168.1.50:9100', mode: 'ok' }]);
      await openPrinters(page);
      await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });
      await printerCard(page, 'Cocina').getByRole('button', { name: es.printers.test }).click();
      expect(await coveredByToast(page)).toEqual([]);
    });
  });
}

test('with a home indicator, a message on a phone stays above it', async ({ page }) => {
  await page.setViewportSize(SIZES.phone);
  await fakeDesktopShell(page, [{ address: '192.168.1.50:9100', mode: 'ok' }]);
  await openPrinters(page);
  await addPrinter(page, { name: 'Cocina', host: '192.168.1.50' });
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--safe-area-inset-bottom', '34px');
  });
  await printerCard(page, 'Cocina').getByRole('button', { name: es.printers.test }).click();
  expect(await coveredByToast(page)).toEqual([]);
  const box = await page.locator('.toast').boundingBox();
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(SIZES.phone.height - 34);
});
