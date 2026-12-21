import { expect, type Page, test } from '@playwright/test';
import {
  addDish,
  expectFootWhole,
  payPart,
  seat,
  send,
  shot,
  split,
  ticket,
  wholeLines,
} from './ticket-helpers';

/**
 * #1191, the third time it came back: the guard of #1196 and #1229 counted `Plato1`, a dish a
 * name of one word with no note, so a line was one row. A real order has "Tacos de bistec al
 * pastor (orden de 3)" with "Sin cebolla" under it (two or three rows), and the ticket kept its
 * four lines only until something was sent, split or repeated. These tests use real lines in the
 * fullest states, on the three tablet shapes, and want the lines to take the height the foot
 * leaves, with the notices and the actions folded into it.
 */

const SIZES = [
  { width: 1280, height: 800 },
  { width: 1024, height: 768 },
  { width: 800, height: 1280 },
];
const LANDSCAPE = SIZES.slice(0, 2);

/** The lines' box takes at least this share of the ticket's own height (Toast shows the check). */
async function linesShare(page: Page): Promise<number> {
  return page.evaluate(() => {
    const box = document.querySelector('.pos-ticket-scroll')?.getBoundingClientRect();
    const all = document.querySelector('.pos-ticket')?.getBoundingClientRect();
    return box === undefined || all === undefined ? 0 : box.height / all.height;
  });
}

for (const size of SIZES) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test.describe(`real lines at ${tag} (#1191)`, () => {
    test('five real dishes, sent with the no-printer notice: four whole lines', async ({
      page,
    }) => {
      await seat(page, size, 5, { real: true });
      await send(page);
      await shot(page, 'real-sent');
      expect(await wholeLines(page), 'sent').toBeGreaterThanOrEqual(4);
      await expectFootWhole(page);
      expect(await linesShare(page), 'share of the ticket').toBeGreaterThanOrEqual(0.35);
    });

    test('sent, split in 3 and one part paid, real lines: four whole lines', async ({ page }) => {
      await seat(page, size, 5, { real: true, price: 9250 * 3 });
      await send(page);
      await split(page, 3);
      await payPart(page);
      await shot(page, 'real-sent-split-paid');
      expect(await wholeLines(page), 'sent, split, paid').toBeGreaterThanOrEqual(4);
      await expectFootWhole(page);
    });

    test('a second round (with its Ronda header) and Repetir in the head: four whole lines', async ({
      page,
    }) => {
      test.setTimeout(90_000);
      const names = await seat(page, size, 4, { real: true });
      await send(page);
      // Rounds are told apart by the time they went out (20 s): the next send is a round.
      await page.waitForTimeout(21_000);
      await addDish(page, names[0] ?? '', true);
      await addDish(page, names[1] ?? '', true);
      await ticket(page)
        .getByRole('button', { name: /^Enviar/ })
        .click();
      await expect(ticket(page).getByTestId('round-head')).toHaveCount(1);
      await shot(page, 'real-two-rounds');
      expect(await wholeLines(page), 'two rounds').toBeGreaterThanOrEqual(4);
      await expectFootWhole(page);
      expect(await linesShare(page), 'share of the ticket').toBeGreaterThanOrEqual(0.35);
    });
  });
}

for (const size of LANDSCAPE) {
  test(`the no-printer notice (two stations and the reason) takes at most 130 px at ${String(size.width)} (#1191)`, async ({
    page,
  }) => {
    await seat(page, size, 5, { real: true });
    await send(page);
    const note = await ticket(page).getByRole('alert').boundingBox();
    expect(note?.height ?? 999, 'the whole notice').toBeLessThanOrEqual(130);
  });
}
