import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { es } from '../../src/strings';
import { expect, SIZE_NAMES, SIZES, test } from '../fixtures';
import {
  category,
  dish,
  itemSheet,
  line,
  openFloor,
  openTable,
  painted,
  settled,
  table,
  ticket,
  toFloor,
} from './pos';

/**
 * Pictures of the POS screens at the four sizes, in light and dark, for people to look at: CI
 * keeps them with each run ("app-shell-screenshots", under `pos/`). Not a comparison against
 * saved images: the look is provisional until the design system exists.
 */

const OUT = path.join(import.meta.dirname, '..', '.screenshots', 'pos');
mkdirSync(OUT, { recursive: true });

/** A floor in the middle of a shift: tables of this waiter, a takeaway order, a quick sale. */
async function busyFloor(page: Page): Promise<void> {
  // The demo restaurant's afternoon, so its open table shows the time it has been there.
  await page.clock.setFixedTime(new Date('2026-12-01T14:05:00-06:00'));
  await openFloor(page);
  await openTable(page, '2', 4);
  await toFloor(page);
  await openTable(page, 'T1', 2);
  await toFloor(page);
  await page.getByRole('button', { name: es.pos.floor.takeout }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Para llevar' })).toBeVisible();
  await toFloor(page);
  await expect(table(page, '2')).toContainText(es.pos.stage.open);
}

/** The sheet of a taco with its choices made: a tortilla, an extra, a note, two of them. */
async function tacoSheet(page: Page): Promise<void> {
  await dish(page, 'Taco al pastor').click();
  const sheet = itemSheet(page, 'Taco al pastor');
  await sheet.getByRole('radio', { name: /^Harina/ }).check();
  await sheet.getByRole('checkbox', { name: /^Queso/ }).check();
  await sheet.getByRole('button', { name: 'Sin cebolla' }).click();
  await sheet.getByRole('button', { name: es.pos.item.more }).click();
  await settled(sheet);
}

/** An order being taken at table 5: tacos with their options, two beers and a flan. */
async function busyOrder(page: Page): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-12-01T14:05:00-06:00'));
  await openFloor(page);
  await openTable(page, '5', 4);
  await tacoSheet(page);
  await page.getByRole('button', { name: new RegExp(`^${es.pos.item.add}`) }).click();
  await category(page, 'Postres');
  await dish(page, 'Flan napolitano').click();
  await category(page, 'Bebidas');
  await dish(page, 'Cerveza').click();
  await dish(page, 'Cerveza').click();
  await expect(dish(page, 'Cerveza')).toContainText('2');
}

const SHOTS: { name: string; go: (page: Page) => Promise<void> }[] = [
  { name: '01-floor', go: busyFloor },
  {
    name: '02-open-table',
    go: async (page) => {
      await busyFloor(page);
      await table(page, '5').click();
      await settled(page.getByRole('dialog'));
    },
  },
  { name: '03-order', go: busyOrder },
  {
    name: '04-dish-options',
    go: async (page) => {
      await page.clock.setFixedTime(new Date('2026-12-01T14:05:00-06:00'));
      await openFloor(page);
      await openTable(page, '5', 4);
      await tacoSheet(page);
    },
  },
  {
    name: '05-ticket',
    go: async (page) => {
      await busyOrder(page);
      await ticket(page);
    },
  },
  {
    name: '06-search',
    go: async (page) => {
      await busyOrder(page);
      await page.getByRole('searchbox', { name: es.pos.menu.searchLabel }).fill('ta');
      await expect(dish(page, 'Taco de asada')).toBeVisible();
    },
  },
  {
    // A message: at the foot of the dishes, clear of the title, the navigation and the bars.
    name: '08-message',
    go: async (page) => {
      await busyOrder(page);
      const bill = await ticket(page);
      await line(bill, 'Flan napolitano')
        .getByRole('button', { name: es.pos.ticket.remove('Flan napolitano') })
        .click();
      await expect(page.locator('.toast')).toContainText(es.pos.ticket.undo);
      // On a phone the ticket was in its sheet: the message is there with it.
    },
  },
  {
    // A message over the menu itself, with the ticket's sheet closed.
    name: '09-message-menu',
    go: async (page) => {
      await busyOrder(page);
      await page
        .getByRole('button', { name: es.pos.ticket.sendCount(3) })
        .filter({ visible: true })
        .first()
        .click();
      await expect(page.locator('.toast')).toContainText(es.pos.ticket.later.send);
    },
  },
  {
    // The demo's table 4: lines the kitchen has, one of them cancelled, and one not sent.
    name: '07-order-sent',
    go: async (page) => {
      await page.clock.setFixedTime(new Date('2026-12-01T14:05:00-06:00'));
      await openFloor(page);
      await table(page, '4').click();
      const several = page.getByRole('dialog').locator('.pos-card', { hasText: 'B-0017' });
      if (await several.isVisible()) await several.click();
      await expect(page.getByRole('heading', { level: 1, name: 'Mesa 4' })).toBeVisible();
      await expect(line(await ticket(page), 'Cerveza')).toBeVisible();
    },
  },
];

for (const size of SIZE_NAMES) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`${size}, ${colorScheme}`, () => {
      test.use({ viewport: SIZES[size], colorScheme, reducedMotion: 'reduce' });

      for (const shot of SHOTS) {
        test(shot.name, async ({ page }) => {
          await shot.go(page);
          await page.evaluate(() => document.fonts.ready);
          await painted(page);
          // The pointer is wherever the last click left it: move it off the content.
          await page.mouse.move(0, 0);
          await page.screenshot({
            path: path.join(OUT, `${size}-${colorScheme}-${shot.name}.png`),
          });
        });
      }
    });
  }
}
