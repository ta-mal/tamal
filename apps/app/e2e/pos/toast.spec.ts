import { es } from '../../src/strings';
import { expect, SIZE_NAMES, SIZES, test } from '../fixtures';
import { addPrinter, fakeDesktopShell, openPrinters, printerCard } from '../printers/shell';
import { coveredByToast, dish, line, openFloor, openTable, table, ticket } from './pos';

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
      await page.getByRole('button', { name: es.pos.orderState.backToFloor }).first().click();
      await expect(page.locator('.toast')).toContainText(es.pos.floor.freed('Mesa 3'));
      expect(await coveredByToast(page)).toEqual([]);
      await expect(table(page, '3')).toContainText(es.pos.stage.free);
    });

    test('an order: a message covers no navigation, title, action bar or ticket foot', async ({
      page,
    }) => {
      await openFloor(page);
      await openTable(page, '5', 2);
      await dish(page, 'Quesadilla').click();
      await dish(page, 'Quesadilla').click();
      // The main action of the screen, wherever it is at this size, answers with a message.
      await page
        .getByRole('button', { name: es.pos.ticket.sendCount(1) })
        .filter({ visible: true })
        .first()
        .click();
      await expect(page.locator('.toast')).toContainText(es.pos.ticket.later.send);
      expect(await coveredByToast(page)).toEqual([]);

      // A sold-out or a paid order says so over the menu too; here, the search has the
      // keyboard's place at the top and the message stays at the foot of the dishes.
      const toast = await page.locator('.toast').boundingBox();
      const items = await page.locator('.pos-items').boundingBox();
      expect(toast?.y ?? 0).toBeGreaterThanOrEqual(items?.y ?? 0);
    });

    test('taking a line off: "Deshacer" is where it can be tapped, also in the ticket\'s sheet', async ({
      page,
    }) => {
      await openFloor(page);
      await openTable(page, '6', 2);
      await dish(page, 'Quesadilla').click();
      const bill = await ticket(page);
      await line(bill, 'Quesadilla')
        .getByRole('button', { name: es.pos.ticket.remove('Quesadilla') })
        .click();
      await expect(page.locator('.toast')).toContainText(es.pos.ticket.removed('Quesadilla'));
      expect(await coveredByToast(page)).toEqual([]);
      await page.locator('.toast').getByRole('button', { name: es.pos.ticket.undo }).click();
      await expect(line(bill, 'Quesadilla')).toHaveCount(1);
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

test('with the keyboard up, a message is lifted above it', async ({ page }) => {
  await page.setViewportSize(SIZES.phone);
  await openFloor(page);
  await openTable(page, '2', 2);
  await dish(page, 'Quesadilla').click();
  await page.getByRole('searchbox', { name: es.pos.menu.searchLabel }).focus();
  // A keyboard over the bottom 336 px: the page is as tall as before, less of it is seen.
  const keyboard = 336;
  await page.evaluate((covered) => {
    const viewport = window.visualViewport;
    if (!viewport) throw new Error('this browser has no visual viewport');
    Object.defineProperty(viewport, 'height', { get: () => window.innerHeight - covered });
  }, keyboard);
  await page
    .locator('.pos-orderbar')
    .getByRole('button', { name: es.pos.ticket.sendCount(1) })
    .click();
  await expect(page.locator('.toast')).toContainText(es.pos.ticket.later.send);
  await expect
    .poll(async () => {
      const box = await page.locator('.toast').boundingBox();
      return box === null ? Number.POSITIVE_INFINITY : box.y + box.height;
    })
    .toBeLessThanOrEqual(SIZES.phone.height - keyboard);
  // Lifted, and still clear of the top bar.
  expect(await coveredByToast(page)).toEqual([]);
});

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
