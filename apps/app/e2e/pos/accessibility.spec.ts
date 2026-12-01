import type { APIRequestContext, Page } from '@playwright/test';
import { es } from '../../src/strings';
import { expect, SIZE_NAMES, SIZES, test } from '../fixtures';
import {
  category,
  dish,
  expectNoViolations,
  itemSheet,
  line,
  openFloor,
  openTable,
  settled,
  snapshotOf,
  table,
  ticket,
  toFloor,
  withSnapshot,
} from './pos';

/**
 * Automated accessibility checks (axe-core: WCAG 2.2 AA and best practices) of the POS
 * screens, at the four sizes and in both themes: names and roles, heading order, and the
 * contrast of every text against what is behind it, in every state a table can be in.
 */

/** A floor with free tables, tables of two waiters, and orders with no table. */
async function busyFloor(page: Page): Promise<void> {
  await openFloor(page);
  await openTable(page, '2', 4);
  await toFloor(page);
  await page.getByRole('button', { name: es.pos.floor.takeout }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: es.pos.orderTitle.takeout }),
  ).toBeVisible();
  await toFloor(page);
  await expect(table(page, '2')).toContainText(es.pos.stage.open);
}

/** An order being taken: a dish with its options and a note, two of another, one sold out. */
async function busyOrder(page: Page): Promise<void> {
  await withSnapshot(page, (snapshot) => {
    const out = snapshot.menu_items.find((item) => item.name === 'Gringa');
    if (out) out.is_available = false;
  });
  await openFloor(page);
  await openTable(page, '5', 4);
  await dish(page, 'Taco al pastor').click();
  const sheet = itemSheet(page, 'Taco al pastor');
  await sheet.getByRole('radio', { name: /^Harina/ }).check();
  await sheet.getByRole('checkbox', { name: /^Queso/ }).check();
  await sheet.getByRole('button', { name: 'Sin cebolla' }).click();
  await sheet.locator('.pos-sheet-submit').click();
  await dish(page, 'Quesadilla').click();
  await dish(page, 'Quesadilla').click();
  await expect(dish(page, 'Quesadilla')).toContainText('2');
}

/** One of each state of the POS screens. `go` leaves the page ready to be checked. */
const SCREENS: { name: string; go: (page: Page) => Promise<void> }[] = [
  { name: 'the floor', go: busyFloor },
  {
    name: 'the floor, only my orders',
    go: async (page) => {
      await busyFloor(page);
      await page.getByRole('button', { name: new RegExp(`^${es.pos.floor.mine}`) }).click();
    },
  },
  {
    name: 'opening a table',
    go: async (page) => {
      await busyFloor(page);
      await table(page, '5').click();
      await settled(page.getByRole('dialog'));
    },
  },
  {
    name: 'an order just opened',
    go: async (page) => {
      await openFloor(page);
      await openTable(page, '3', 2);
    },
  },
  { name: 'an order being taken', go: busyOrder },
  {
    name: 'an order with a message on it',
    go: async (page) => {
      await busyOrder(page);
      await page
        .getByRole('button', { name: es.pos.ticket.sendCount(2) })
        .filter({ visible: true })
        .first()
        .click();
      await expect(page.locator('.toast')).toContainText(es.pos.ticket.later.send);
    },
  },
  {
    name: 'the ticket of an order',
    go: async (page) => {
      await busyOrder(page);
      await ticket(page);
    },
  },
  {
    name: 'the sheet of a dish, with a choice still missing',
    go: async (page) => {
      await openFloor(page);
      await openTable(page, '3', 4);
      await dish(page, 'Taco al pastor').click();
      const sheet = itemSheet(page, 'Taco al pastor');
      await sheet.getByRole('checkbox', { name: /^Queso/ }).check();
      await settled(sheet);
    },
  },
  {
    name: 'the sheet of a line being changed',
    go: async (page) => {
      await busyOrder(page);
      await line(await ticket(page), 'Taco al pastor')
        .getByRole('button', { name: es.pos.ticket.editSpoken('Taco al pastor') })
        .click();
      await settled(itemSheet(page, 'Taco al pastor'));
    },
  },
  {
    name: 'a search with no result',
    go: async (page) => {
      await openFloor(page);
      await openTable(page, '3', 2);
      await page.getByRole('searchbox', { name: es.pos.menu.searchLabel }).fill('zzz');
      await expect(page.getByText(es.pos.menu.noResultsTitle('zzz'))).toBeVisible();
    },
  },
  {
    name: 'another category',
    go: async (page) => {
      await openFloor(page);
      await openTable(page, '3', 2);
      await category(page, 'Bebidas');
      await expect(dish(page, 'Cerveza')).toBeVisible();
    },
  },
];

/** The demo's order (lines sent, one cancelled, one waiting), as an order of its own. */
async function sentOrder(page: Page, request: APIRequestContext): Promise<void> {
  const served = await snapshotOf(request);
  const demo = served.open_orders.find((order) => order.folio === 'B-0017');
  if (!demo) throw new Error('the demo has an open order');
  const folio = `A-${crypto.randomUUID().slice(0, 8)}`;
  // It reaches this device in its snapshot, and no other test sees it.
  await withSnapshot(page, (snapshot) => {
    snapshot.open_orders.push({
      ...demo,
      id: crypto.randomUUID(),
      folio,
      channel: 'delivery',
      table_id: null,
      table_label: null,
    });
  });
  await openFloor(page);
  await page.locator('.pos-card', { hasText: folio }).first().click();
  await expect(line(await ticket(page), 'Cerveza')).toBeVisible();
}

for (const size of SIZE_NAMES) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`${size}, ${colorScheme}`, () => {
      // No animation: contrast is measured on the final colours, not halfway through a fade.
      test.use({ viewport: SIZES[size], colorScheme, reducedMotion: 'reduce' });

      for (const screen of SCREENS) {
        test(`${screen.name} has no accessibility violation`, async ({ page }) => {
          await screen.go(page);
          await expectNoViolations(page, `${screen.name}, ${size}, ${colorScheme}`);
        });
      }

      test('an order with sent and cancelled lines has no accessibility violation', async ({
        page,
        request,
      }) => {
        await sentOrder(page, request);
        await expectNoViolations(page, `sent lines, ${size}, ${colorScheme}`);
        // And the options of a line the kitchen has.
        await line(await ticket(page), 'Agua de horchata').click();
        const options = page.getByRole('dialog', {
          name: es.pos.ticket.lineTitle('3', 'Agua de horchata'),
        });
        await settled(options);
        await expectNoViolations(page, `line options, ${size}, ${colorScheme}`);
      });
    });
  }
}
