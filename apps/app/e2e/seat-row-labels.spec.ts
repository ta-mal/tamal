import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import { withLocationLock } from './locationLock';
import { expectFootWhole, seat, wholeLines } from './ticket-helpers';

/**
 * #1951 (waiter loop r82): with seats on, the order screen has two rows of numbers, the people at
 * the table and the seat the next dishes go to. At 1024 x 768 the seat row had no label, its
 * "Mesa" chip was cut and its "+" sat half off the panel; with 7 guests seat 7 was out of sight.
 * Both rows now say what they are ("Personas", "Asiento"), and every chip of both rows lies whole
 * inside the order's panel, 44 px tall, at a landscape and a portrait tablet and up to 12 guests.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const SIZES = [
  { width: 1024, height: 768 },
  { width: 800, height: 1280 },
];
const GUESTS = [6, 7, 12];
const MIN_LINES = 4;

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

async function locationUrl(page: Page): Promise<string> {
  const answer = await page.request.get('/v1/locations', { headers: OWNER });
  const [first] = ((await answer.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo has no location.');
  return `/v1/locations/${first.id}`;
}

async function setSeats(page: Page, url: string, on: boolean) {
  const done = await page.request.patch(url, { headers: OWNER, data: { seats_enabled: on } });
  expect(done.ok()).toBe(true);
}

/** `inner` lies whole inside `outer` (a pixel of rounding allowed). */
async function expectInside(inner: Locator, outer: Locator, what: string): Promise<void> {
  const a = await inner.boundingBox();
  const b = await outer.boundingBox();
  expect(a, what).not.toBeNull();
  expect(b, what).not.toBeNull();
  expect(a?.x ?? 0, `${what}: left`).toBeGreaterThanOrEqual((b?.x ?? 0) - 1);
  expect((a?.x ?? 0) + (a?.width ?? 0), `${what}: right`).toBeLessThanOrEqual(
    (b?.x ?? 0) + (b?.width ?? 0) + 1,
  );
  expect(a?.y ?? 0, `${what}: top`).toBeGreaterThanOrEqual((b?.y ?? 0) - 1);
  expect((a?.y ?? 0) + (a?.height ?? 0), `${what}: bottom`).toBeLessThanOrEqual(
    (b?.y ?? 0) + (b?.height ?? 0) + 1,
  );
}

for (const size of SIZES) {
  for (const guests of GUESTS) {
    const tag = `${String(size.width)}x${String(size.height)}, ${String(guests)} guests`;
    test(`both number rows are labelled and whole in the panel at ${tag}`, async ({ page }) => {
      test.setTimeout(150_000); // the other browser may hold the location first
      await withLocationLock(async () => {
        const url = await locationUrl(page);
        await setSeats(page, url, true);
        try {
          // A table of its own with five dishes on it: the lines must keep their room.
          await seat(page, size, 5);

          const people = ticket(page).getByRole('group', { name: '¿Cuántas personas?' });
          if (guests <= 6) {
            await people.getByRole('button', { name: `${String(guests)} personas` }).click();
          } else {
            // TM-2287: "+" opens the pad; the count is typed.
            await people.getByRole('button', { name: /^Más/ }).click();
            for (const digit of String(guests)) {
              await page.getByRole('button', { name: digit, exact: true }).click();
            }
            await page.getByRole('button', { name: 'OK', exact: true }).click();
          }
          const seats = ticket(page).getByRole('group', { name: 'Asiento', exact: true });
          await expect(seats).toBeVisible();
          await expect(
            seats.getByRole('button', { name: `Asiento ${String(guests)}` }),
          ).toHaveCount(1);

          // Each row says what it is, in words a waiter reads at a glance.
          await expect(people.getByText('Personas', { exact: true })).toBeVisible();
          await expect(seats.getByText('Asiento', { exact: true })).toBeVisible();

          // Every chip of both rows is whole inside the panel and 44 px tall to tap.
          for (const row of [people, seats]) {
            const chips = await row.getByRole('button').all();
            expect(chips.length).toBeGreaterThanOrEqual(7);
            for (const [at, chip] of chips.entries()) {
              await expectInside(chip, ticket(page), `chip ${String(at)}`);
              const box = await chip.boundingBox();
              expect(box?.height ?? 0, `chip ${String(at)} height`).toBeGreaterThanOrEqual(44 - 1);
            }
          }
          // The seat row shows seat N and "+" without any scrolling.
          await expectInside(
            seats.getByRole('button', { name: `Asiento ${String(guests)}` }),
            ticket(page),
            'the last seat',
          );
          await expectInside(
            seats.getByRole('button', { name: 'Otro asiento' }),
            ticket(page),
            'the "+"',
          );

          // The two rows leave the lines their room (#1191 asks four whole lines) and the foot.
          // A table of 12 has a third row of seat chips: one line less, the rest scrolls.
          expect(await wholeLines(page)).toBeGreaterThanOrEqual(
            guests > 8 ? MIN_LINES - 1 : MIN_LINES,
          );
          await expectFootWhole(page);
        } finally {
          await setSeats(page, url, false);
        }
      });
    });
  }
}
