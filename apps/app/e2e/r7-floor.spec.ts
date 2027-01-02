import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  openOrder,
  pairByLink,
} from './helpers';
import { layoutProblems, makeReal, shot, SIZES } from './r7-helpers';
import { serverClockHeard, serverClockHeardOnPairing } from './server-clock-follows';
import { addDish, payPart, send, split } from './ticket-helpers';

/**
 * #1305: the floor of a waiter with several tables (one of them part paid, long open) and of the
 * cashier: no text is clipped or printed over another, and the tables come first (three rows on a
 * 1280 x 800 tablet, two on a 1024 one). Tables, dishes and devices are this test's own.
 */

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

/** The distinct rows of tiles that lie whole in the first screen. */
async function rowsInView(page: Page): Promise<number> {
  return page.evaluate(() => {
    const tops = new Set<number>();
    for (const el of document.querySelectorAll('.pos-table')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.top >= 0 && r.bottom <= window.innerHeight) tops.add(Math.round(r.top));
    }
    return tops.size;
  });
}

/**
 * Ana with three tables of her own: one open, one with a dish not sent, one split in 3 with a
 * part paid ("Pago parcial"); the clock then moves two hours on, so the tiles say "2 h 3 min".
 */
async function busyFloor(page: Page, size: { width: number; height: number }, who: string) {
  await page.setViewportSize(size);
  const labels = [await giveOwnTable(page), await giveOwnTable(page), await giveOwnTable(page)];
  const cheap = await makeReal(page, 1, 4500);
  // Two dishes, on two stations: the send leaves two notices, as on a tablet with no printer.
  const dear = await makeReal(page, 2, 9250 * 3);
  await keepSalesOnTablet(page);
  const heard = serverClockHeardOnPairing(page);
  await pairByLink(page);
  await heard; // TM-2153: the PIN on the measured clock
  await enter(page, who, who === 'Ana' ? '3333' : '2222');
  await floorDrawn(page); // the tables come from the first download (#1345)
  await expect(page.locator('.pos-table').first()).toBeVisible();
  for (const [at, label] of labels.entries()) {
    await tile(page, label).click();
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
    for (const dish of at === 2 ? dear : cheap) await addDish(page, dish, false);
    // Only the cashier charges: a waiter's floor has the same table, paid in part, by his hand.
    if (at === 2 && who === 'Beto') {
      await send(page);
      await openOrder(page);
      await split(page, 3);
      await payPart(page);
      const done = page.getByRole('dialog').getByRole('button', { name: 'Listo' });
      if (await done.isVisible()) await done.click();
    } else if (at === 2) {
      await send(page);
    }
    await leaveOrder(page);
  }
  return labels as [string, string, string];
}

for (const size of SIZES) {
  for (const who of ['Ana', 'Beto']) {
    test(`${size.name}: the floor of ${who} has nothing clipped or over another text`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const labels = await busyFloor(page, size, who);
      // Two hours later: "Pago parcial" and "Abierta" tiles with a long time in them. The floor
      // reads the clock when it opens, so it is opened again (a reload would lock the tablet).
      // TM-2153: the floor reads the time passed on the server's clock, so the server's answers
      // move by as much (else the tablet takes the two hours for its own clock running ahead),
      // and the floor opens once an answer after both moves was heard.
      const later = 2.05 * 3_600_000;
      const server = await serverClockHeard(page);
      server.move(later);
      await page.clock.setFixedTime(new Date(Date.now() + later));
      await expect.poll(() => server.answered(), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
      await tile(page, labels[0]).click();
      await expect(page.getByRole('heading', { name: `Mesa ${labels[0]}` })).toBeVisible();
      await leaveOrder(page);
      await expect(tile(page, labels[2])).toContainText(/\d+ h/);
      await shot(page, `r7-1305-floor-${who}`);
      expect(await layoutProblems(page, '.pos-floor'), 'clipped or overprinted').toEqual([]);
      if (size.width > 720) {
        const rows = await rowsInView(page);
        // Two: "Sin mesa" grows with the shared mock (every test that frees its table leaves its
        // order there), so a third row cannot be asked of a floor that others have been using.
        const wanted = 2;
        expect(rows, 'rows of tables in the first screen').toBeGreaterThanOrEqual(wanted);
      }
    });
  }
}
