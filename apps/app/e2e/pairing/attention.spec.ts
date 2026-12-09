import type { PushRequest } from '@tamal/api-client';
import type { Locator, Page } from '@playwright/test';
import { API_URL } from '../../playwright.config';
import { es } from '../../src/strings';
import { expect, SIZES } from '../fixtures';
import {
  enterAs,
  lock,
  openDiagnostics,
  pairDevice,
  pinPad,
  staffCard,
  stickingOut,
  test,
  tooSmall,
} from './device';

/**
 * A paired device that has something a person must look at, locked and open: the lock screen
 * (#141) with what the device still has to send (#143) and a ticket that did not print (#167).
 *
 * Locked, the device says that there is something and how much, to whoever walks by, and
 * nothing more: no list, no folio, no table, and no button that leads to them. The person who
 * enters with their PIN finds the same words in the frame, with the way to the lists.
 *
 * And a locked device keeps working for its location: when the network is back, what was
 * sold on it reaches the server with nobody signed in.
 */

const KEEPS_SCROLLING = 1;

/** What a screen that prints leaves behind when the ticket could go nowhere. */
async function aTicketDidNotPrint(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (localStorage.getItem('tamal.printQueue') !== null) return;
    const at = new Date().toISOString();
    const job = {
      id: 'job-1',
      ticket: {
        kind: 'bill',
        title: 'Cuenta · Mesa 4 · B-0042',
        blocks: [{ type: 'text', text: 'PRECUENTA', align: 'center', bold: true }],
        copyLabel: 'REIMPRESIÓN',
      },
      route: { to: 'receipts' },
      printerId: null,
      printerName: null,
      state: 'failed',
      cause: 'unavailable',
      attempts: 0,
      paperLow: false,
      createdAt: at,
      updatedAt: at,
      dedupeKey: null,
      source: null,
      copyOf: null,
    };
    localStorage.setItem('tamal.printQueue', JSON.stringify([job]));
  });
}

/** Makes `count` orders on the device check: each is opened with one dish and cancelled. */
async function sell(page: Page, count: number): Promise<void> {
  for (let made = 0; made < count; made += 1) {
    await page.locator('.diag-item:not([disabled])').first().click();
    await expect(page.locator('.diag-order-lines li')).toHaveCount(1);
    await page.getByRole('button', { name: es.order.clear }).click();
    await expect(page.locator('.diag-order-lines li')).toHaveCount(0);
  }
}

const connection = (page: Page) => page.locator('.conn');
const printBar = (page: Page) => page.locator('.print-bar');

/** Each of these is below the one before it, and none covers another. */
async function expectStacked(parts: Locator[]): Promise<void> {
  let floor = -KEEPS_SCROLLING;
  for (const part of parts) {
    const box = await part.boundingBox();
    if (box === null) throw new Error('A part of the screen has no place on it.');
    expect(box.height).toBeGreaterThan(20);
    expect(box.y).toBeGreaterThanOrEqual(floor);
    floor = box.y + box.height - KEEPS_SCROLLING;
  }
}

for (const size of ['phone', 'tabletPortrait'] as const) {
  test.describe(`something to look at (${size}, ${SIZES[size].width}x${SIZES[size].height})`, () => {
    test.use({ viewport: SIZES[size] });

    test('a locked device says it without details, and whoever enters gets the lists', async ({
      page,
      context,
      request,
    }) => {
      // Every order the page sends to the server.
      const pushed = new Set<string>();
      page.on('request', (sent) => {
        if (sent.method() !== 'POST' || !sent.url().endsWith('/v1/pos/sync/push')) return;
        for (const order of (sent.postDataJSON() as PushRequest).orders ?? []) pushed.add(order.id);
      });
      await aTicketDidNotPrint(page);
      await pairDevice(page);
      await enterAs(page, 'ana');
      await openDiagnostics(page);
      // The device check is a piece of the app a browser fetches when it is first opened: it
      // has to be on the page before the network goes.
      await expect(page.locator('.diag-item').first()).toBeVisible();
      await context.setOffline(true);
      await sell(page, 2);
      await page.getByRole('link', { name: es.common.back }).click();

      // In the frame: no connection and what waits, then the ticket, then the screen.
      await expect(connection(page)).toContainText(es.connection.offline);
      await expect(connection(page)).toContainText('2 cambios guardados en este dispositivo');
      await expect(printBar(page)).toContainText(es.printing.attention(1));
      await expectStacked([connection(page), printBar(page), page.locator('main#contenido')]);
      expect(await stickingOut(page), 'sticking out: the frame').toEqual([]);

      await lock(page);

      // Locked: the same two things are said, above the people, and that is all.
      await expect(connection(page)).toContainText(es.connection.offline);
      await expect(connection(page)).toContainText('2 cambios guardados en este dispositivo');
      await expect(printBar(page)).toContainText(es.printing.attention(1));
      await expectStacked([connection(page), printBar(page), page.locator('main.lock')]);
      // No way to a list from here, and nothing of an order or a ticket on the screen.
      await expect(page.getByRole('button', { name: es.outbox.see })).toHaveCount(0);
      await expect(printBar(page).getByRole('button')).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const said = await page.locator('.app').innerText();
      expect(said).not.toMatch(/Mesa 4|B-0042|Cuenta \S+-\d{4}/);
      expect(await stickingOut(page), 'sticking out: the lock screen').toEqual([]);
      expect(await tooSmall(page), 'too small: the lock screen').toEqual([]);

      // The lock screen still works under them: the pad is whole on the screen.
      await staffCard(page, 'ana').click();
      for (const key of await pinPad(page).getByRole('button').all()) {
        await expect(key).toBeInViewport({ ratio: 1 });
      }

      // Ana enters again: the same words, now with the way to each list.
      await enterAs(page, 'ana');
      await connection(page).getByRole('button', { name: es.outbox.see }).click();
      const outbox = page.getByRole('dialog').filter({ hasText: es.outbox.sheetTitle });
      await expect(outbox.locator('.outbox-row')).toHaveCount(2);
      await outbox.getByRole('button', { name: es.common.close }).first().click();
      await printBar(page).getByRole('button', { name: es.printing.attentionAction }).click();
      const jobs = page.getByRole('dialog').filter({ hasText: es.printing.sheetTitle });
      await expect(jobs.getByRole('listitem')).toHaveCount(1);
      await jobs.getByRole('button', { name: es.common.close }).first().click();

      // Locked again, and the network comes back: the device sends what it held by itself,
      // with nobody signed in, and stops saying that it waits.
      expect([...pushed]).toEqual([]);
      await lock(page);
      await context.setOffline(false);
      await expect(connection(page).filter({ hasText: 'cambios guardados' })).toHaveCount(0, {
        timeout: 20_000,
      });
      await expect.poll(() => pushed.size, { timeout: 20_000 }).toBe(2);
      for (const id of pushed) {
        expect((await request.get(`${API_URL}/v1/orders/${id}`)).ok(), `order ${id}`).toBe(true);
      }
      // The ticket still has to be looked at, and the lock screen still says so.
      await expect(printBar(page)).toContainText(es.printing.attention(1));
    });
  });
}
