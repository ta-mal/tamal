import { randomUUID } from 'node:crypto';
import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, floorDrawn, leaveOrder, pairByLink, tapDish } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1553: on a 390 px phone the "Lista para servir" chip lay on top of the table's total, so the
 * waiter could not read what the table owes and a tap there marked it served. At every width the
 * chip and the total are whole, inside the tile, and never touch; the chip's tap area stays off
 * the total. Against the shared mock: the test has its own table and archives its dish.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const WIDTHS = [320, 360, 390, 430, 1024];
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('Nothing to measure: the element has no box.');
  return box;
}

const apart = (a: Box, b: Box) =>
  a.x + a.width <= b.x + 0.5 ||
  b.x + b.width <= a.x + 0.5 ||
  a.y + a.height <= b.y + 0.5 ||
  b.y + b.height <= a.y + 0.5;

const inside = (inner: Box, outer: Box) =>
  inner.x >= outer.x - 0.5 &&
  inner.y >= outer.y - 0.5 &&
  inner.x + inner.width <= outer.x + outer.width + 0.5 &&
  inner.y + inner.height <= outer.y + outer.height + 0.5;

test.describe('the ready chip and the total of a tile (#1553)', () => {
  test.setTimeout(150_000);
  let made: string | null = null;
  test.afterEach(async ({ page }) => {
    if (made === null) return;
    await page.request
      .patch(`/v1/menu/items/${made}`, {
        headers: OWNER,
        data: { is_active: false },
        timeout: 5_000,
      })
      .catch(() => undefined);
    made = null;
  });

  test('the chip and a long total never overlap, at phone and tablet widths', async ({
    page,
    browser,
    baseURL,
  }) => {
    const table = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const dish = unique('Pozole');
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
    const stations = await page.request.get('/v1/stations', { headers: OWNER });
    const station = (
      (await stations.json()) as { items: { id: string; kind: string }[] }
    ).items.find((s) => s.kind === 'kitchen');
    if (first === undefined || station === undefined) throw new Error('The demo menu is missing.');
    // $1,075.00: the longest total the tile has to hold.
    const answer = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name: dish, category_id: first.id, price: 107500, station_id: station.id },
    });
    expect(answer.ok()).toBe(true);
    made = ((await answer.json()) as { id: string }).id;

    const context = await browser.newContext({
      ...(baseURL === undefined ? {} : { baseURL }),
      locale: 'es-MX',
    });
    try {
      // A table only this tablet has (the mock is shared with every other test).
      await context.addInitScript((t) => {
        const send = window.fetch.bind(window);
        window.fetch = async (input, init) => {
          const response = await send(input, init);
          const url = input instanceof Request ? input.url : String(input);
          if (!new URL(url, window.location.href).pathname.endsWith('/v1/pos/snapshot')) {
            return response;
          }
          if (!response.ok) return response;
          const body = (await response.clone().json()) as {
            areas: { id: string }[];
            tables: Record<string, unknown>[];
          };
          const [area] = body.areas;
          if (area === undefined) return response;
          body.tables.push({
            id: t.id,
            area_id: area.id,
            label: t.label,
            seats: 4,
            sort_order: 1000,
            is_active: true,
            version: 1,
          });
          return new Response(JSON.stringify(body), {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
        };
      }, table);
      const tablet = await context.newPage();
      await pairByLink(tablet);
      await enter(tablet, 'Beto', '2222');
      await floorDrawn(tablet);

      await tile(tablet, table.label).click();
      await menu(tablet).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
      await tapDish(menu(tablet).getByRole('button', { name: new RegExp(dish) }));
      await tablet.getByRole('button', { name: /^Enviar \(/ }).click();
      await expect(tablet.getByRole('button', { name: /^Enviar \(/ })).toHaveCount(0);
      await leaveOrder(tablet);
      await floorDrawn(tablet);

      await navigation(tablet).getByRole('button', { name: 'Cocina', exact: true }).click();
      const ticket = tablet.getByTestId('cocina-ticket').filter({ hasText: dish });
      await expect(ticket).toHaveCount(1);
      await ticket.getByRole('button', { name: /^Listo/ }).click();
      await expect(tablet.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, {
        timeout: 15_000,
      });
      await navigation(tablet).getByRole('button', { name: 'Mesas', exact: true }).click();
      await floorDrawn(tablet);

      for (const width of WIDTHS) {
        await tablet.setViewportSize({ width, height: width >= 1024 ? 768 : 844 });
        await floorDrawn(tablet);
        const mine = tile(tablet, table.label);
        const serve = tablet.getByRole('button', {
          name: `Mesa ${table.label}, Lista para servir. Toca cuando la sirvas.`,
        });
        await expect(serve).toBeVisible();
        await mine.scrollIntoViewIfNeeded();
        const amount = mine.locator('.pos-table-amount');
        await expect(amount).toHaveText('$1,075.00');
        const [tileBox, amountBox, pillBox, serveBox] = [
          await boxOf(mine),
          await boxOf(amount),
          await boxOf(serve.locator('.pos-pill')),
          await boxOf(serve),
        ];
        const at = `at ${width} px ${JSON.stringify({ tileBox, amountBox, pillBox, serveBox })}`;
        expect(inside(amountBox, tileBox), `the total is inside the tile ${at}`).toBe(true);
        expect(inside(pillBox, tileBox), `the chip is inside the tile ${at}`).toBe(true);
        expect(inside(serveBox, tileBox), `the chip's tap area is inside the tile ${at}`).toBe(
          true,
        );
        expect(apart(pillBox, amountBox), `the chip does not touch the total ${at}`).toBe(true);
        expect(apart(serveBox, amountBox), `the chip's tap area is off the total ${at}`).toBe(true);
        await tablet.screenshot({
          path: `${process.env.TM1553_SHOTS ?? 'e2e/.results'}/ready-${width}.png`,
        });
      }
    } finally {
      await context.close();
    }
  });
});
