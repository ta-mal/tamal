import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  lockTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * TM-2148 (proposed, recommended default, waiter loop r129): a station chip on Cocina shows its
 * pending tickets ("Barra 2", nothing at 0), and an empty station says "Hay 1 comanda en Barra."
 * with one tap to that station. The test's tablet gets two stations of its own, so what the other
 * tests leave on Cocina and Barra changes nothing; the sale is kept on the tablet. The rules are
 * pinned by `stationCounts.test.ts`.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} x${Math.random().toString(36).slice(2, 7)}`;
const SIZES = [
  { name: 'phone 390x844', viewport: { width: 390, height: 844 } },
  { name: 'portrait tablet 768x1024', viewport: { width: 768, height: 1024 } },
];

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const chip = (page: Page, name: string, count?: number) =>
  page.locator('.cocina-stations').getByRole('button', {
    name: count === undefined ? name : `${name} ${String(count)}`,
    exact: true,
  });

/**
 * The mock keeps no station a test creates, so this tablet's download (`/v1/pos/snapshot`) gets
 * two more stations of its own, and the dish is made to go to the second: what other tests leave
 * on Cocina and Barra changes nothing here. Call it before the page loads the app.
 */
async function giveOwnStations(page: Page, quiet: string, busy: string, dish: string) {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name: dish, category_id: category.id, price: 3500 },
  });
  expect(made.ok()).toBe(true);
  const ids = { quiet: randomUUID(), busy: randomUUID() };
  await page.addInitScript(
    (own) => {
      const send = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const response = await send(input, init);
        const url = input instanceof Request ? input.url : String(input);
        if (!new URL(url, window.location.href).pathname.endsWith('/v1/pos/snapshot')) {
          return response;
        }
        if (!response.ok) return response;
        const body = (await response.clone().json()) as {
          location: { id: string };
          stations: Record<string, unknown>[];
          menu_items: { name: string; station_id?: string | null }[];
        };
        for (const [id, name] of [
          [own.quiet, own.quietName],
          [own.busy, own.busyName],
        ] as const) {
          body.stations.push({
            id,
            location_id: body.location.id,
            name,
            kind: 'bar',
            is_active: true,
            sort_order: 1000,
            version: 1,
          });
        }
        for (const item of body.menu_items) {
          if (item.name === own.dish) item.station_id = own.busy;
        }
        return new Response(JSON.stringify(body), {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      };
    },
    { ...ids, quietName: quiet, busyName: busy, dish },
  );
}

test.describe('Cocina station chips carry their count (TM-2148)', () => {
  for (const size of SIZES) {
    test(`${size.name}: the count on the other chip, the line on the empty one, one tap there`, async ({
      page,
    }) => {
      test.setTimeout(150_000);
      await page.setViewportSize({ width: 1280, height: 800 });
      const label = await giveOwnTable(page);
      const quiet = unique('Plancha');
      const busy = unique('Horno');
      const dish = unique('Pan');
      await giveOwnStations(page, quiet, busy, dish);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Beto', '2222');
      await page
        .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
        .click();
      await orderOpened(page);
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
      await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
      await page.getByRole('button', { name: /^Enviar \(/ }).click();
      await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
      await lockTablet(page);

      // The cook opens the empty station: the other chip says 1, its own says nothing.
      await page.setViewportSize(size.viewport);
      await enter(page, 'Chuy', '4444');
      await expect(page.getByTestId('cocina')).toBeVisible();
      await chip(page, quiet).click();
      await expect(chip(page, quiet)).toHaveAttribute('aria-pressed', 'true');
      await expect(chip(page, busy, 1)).toBeVisible();
      await expect(page.getByTestId('cocina-empty')).toBeVisible();
      // The line points at the station with most tickets. The real Cocina and Barra may hold
      // other tests' tickets (more than this test's one), so the line is checked against the
      // chips on screen, whichever station is the busiest; the first on a tie.
      const line = page.getByTestId('cocina-empty-other');
      await expect(line).toBeVisible();
      const chips = await page.locator('.cocina-stations button').allTextContents();
      const others = chips
        .filter((text) => !text.startsWith(quiet))
        .map((text) => {
          const found = /^(.*?)(?: (\d+))?$/.exec(text.trim());
          return { name: found?.[1] ?? '', count: Number(found?.[2] ?? 0) };
        })
        .filter((s) => s.count > 0);
      const top = others.reduce((a, b) => (b.count > a.count ? b : a));
      const words = top.count === 1 ? 'comanda' : 'comandas';
      await expect(line).toHaveText(`Hay ${String(top.count)} ${words} en ${top.name}.`);
      const box = await line.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(56);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(size.viewport.width);

      // One tap on the line opens that station.
      await line.click();
      await expect(
        page.locator('.cocina-stations').getByRole('button', {
          name: `${top.name} ${String(top.count)}`,
          exact: true,
        }),
      ).toHaveAttribute('aria-pressed', 'true');

      // This test's own station, with its one ticket.
      await chip(page, busy, 1).click();
      await expect(chip(page, busy, 1)).toHaveAttribute('aria-pressed', 'true');
      const ticket = page.getByTestId('cocina-ticket').filter({ hasText: dish });
      await expect(ticket).toHaveCount(1);

      // Live: "Listo" takes the number off the chip and the quiet chip stays plain.
      await ticket.getByRole('button', { name: /^Listo/ }).click();
      await expect(ticket).toHaveCount(0);
      await expect(chip(page, busy)).toBeVisible();
      await expect(chip(page, quiet)).toBeVisible();
      // The open station is empty now: a line, if any, never points back at it.
      await expect(page.getByTestId('cocina-empty-other').filter({ hasText: busy })).toHaveCount(0);
    });
  }
});
