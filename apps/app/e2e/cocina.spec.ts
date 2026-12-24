import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { navigation } from './shell-helpers';

/**
 * The Cocina screen (TM-1407): the tickets sent to a station, a big "Listo" that clears one, and
 * the clearing reaching the server as an order event. Against the mock API; no printer is needed
 * (a browser with no printer set up tries nothing).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const LOCATION = '705e8e51-376b-5785-adbb-405eff4e2a22';
const SAMPLES = process.env.TAMAL_COCINA_SAMPLES;
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const SIZES = [
  { name: '1280x800', viewport: { width: 1280, height: 800 } },
  { name: '1024x768', viewport: { width: 1024, height: 768 } },
];

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

async function makeDish(page: Page, name: string): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
}

/** Opens a table of its own, adds one dish `qty` times and sends the order. Returns the table. */
async function sendDish(page: Page, label: string, dish: string, taps = 1): Promise<void> {
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await addAndSend(page, dish, taps);
}

/** On an open order: taps the dish `taps` times and sends. A tablet with no printer stays here. */
async function addAndSend(page: Page, dish: string, taps = 1): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  for (let n = 0; n < taps; n += 1) {
    await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  }
  await page.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(page.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
  await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
}

async function openCocina(page: Page): Promise<void> {
  await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
  await expect(page.getByTestId('cocina')).toBeVisible();
}

async function tablet(page: Page, pushing: boolean): Promise<{ label: string; dish: string }> {
  const label = await giveOwnTable(page);
  const dish = unique('Pozole');
  await makeDish(page, dish);
  if (!pushing) await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  return { label, dish };
}

const ticketOf = (page: Page, dish: string) =>
  page.getByTestId('cocina-ticket').filter({ hasText: dish });

test.describe('Cocina (TM-1407)', () => {
  for (const size of SIZES) {
    test(`${size.name}: a sent ticket shows its dishes and "Listo" clears it`, async ({
      page,
    }, info) => {
      test.setTimeout(120_000);
      await page.setViewportSize(size.viewport);
      const { label, dish } = await tablet(page, false);
      await sendDish(page, label, dish, 2);
      await openCocina(page);

      const ticket = ticketOf(page, dish);
      await expect(ticket).toHaveCount(1);
      await expect(ticket).toContainText(`Mesa ${label}`);
      await expect(ticket).toContainText('2');
      await expect(ticket.locator('.cocina-age')).toHaveText(/ahora|hace \d+ min/);
      const ready = ticket.getByRole('button', { name: /^Listo/ });
      // A thumb-sized tap: at least 56 px tall, and the ticket fits the screen.
      const box = await ready.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(56);
      expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(size.viewport.width);
      if (SAMPLES !== undefined && info.project.name === 'chromium') {
        await page.screenshot({ path: path.join(SAMPLES, `cocina-${size.name}.png`) });
      }

      await ready.click();
      await expect(ticketOf(page, dish)).toHaveCount(0);
      // "Listo" is saved after its 5 s of "Deshacer" (#1425); the notice going is the signal.
      await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
        timeout: 15_000,
      });
      // Still gone after a reload: the fact is saved on the tablet.
      await page.reload();
      await enter(page, 'Beto', '2222');
      await openCocina(page);
      await expect(ticketOf(page, dish)).toHaveCount(0);
    });
  }

  test('a second send is its own ticket, an addition, and newest comes last', async ({ page }) => {
    test.setTimeout(120_000);
    const { label, dish } = await tablet(page, false);
    await sendDish(page, label, dish);
    await orderOpened(page);
    await addAndSend(page, dish);
    await openCocina(page);

    const tickets = ticketOf(page, dish);
    await expect(tickets).toHaveCount(2);
    await expect(tickets.nth(0)).not.toContainText('Adición');
    await expect(tickets.nth(1)).toContainText('Adición');
    await tickets
      .nth(0)
      .getByRole('button', { name: /^Listo/ })
      .click();
    await expect(ticketOf(page, dish)).toHaveCount(1);
    await expect(ticketOf(page, dish)).toContainText('Adición');
  });

  test('"Listo" reaches the server as an order event, like any fact', async ({ page }) => {
    test.setTimeout(150_000);
    const { label, dish } = await tablet(page, true);
    await sendDish(page, label, dish);
    await openCocina(page);
    await ticketOf(page, dish)
      .getByRole('button', { name: /^Listo/ })
      .click();
    await expect(ticketOf(page, dish)).toHaveCount(0);

    // The mock holds the order with its `kitchen_ready` event once the tablet pushed it.
    await expect
      .poll(
        async () => {
          let cursor = '0';
          for (let pages = 0; pages < 1000; pages += 1) {
            const answer = await page.request.get(
              `/v1/pos/sync/pull?location_id=${LOCATION}&cursor=${cursor}&limit=500`,
            );
            const body = (await answer.json()) as {
              changes: {
                orders: {
                  lines: { name: string }[];
                  events: { kind: string; data: { station_id?: string; line_ids?: string[] } }[];
                }[];
              };
              cursor: string;
              has_more: boolean;
            };
            const mine = body.changes.orders.find((o) => o.lines.some((l) => l.name === dish));
            const ready = mine?.events.find((e) => e.kind === 'kitchen_ready');
            if (ready !== undefined) return ready.data.line_ids?.length ?? 0;
            if (!body.has_more) return 0;
            cursor = body.cursor;
          }
          return 0;
        },
        { timeout: 60_000 },
      )
      .toBe(1);
  });
});
