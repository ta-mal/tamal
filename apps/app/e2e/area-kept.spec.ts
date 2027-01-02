import { expect, type Page, test } from './base';
import {
  enter,
  floorDrawn,
  keepSalesOnTablet,
  leaveOrder,
  lockTablet,
  pairByLink,
  tapTable,
} from './helpers';

/**
 * TM-2253 (proposed, recommended default, waiter loop r147): the area chip chosen on Mesas is
 * kept while the same person stays signed in (open a table, come back: still chosen), a new
 * sign-in starts on every area, and the area chips are on screen with no swipe, phone or tablet.
 *
 * The mock is shared and never reset, so the test adds nothing to it: its own areas and tables
 * are put in the tablet's snapshot (and vanish with the page).
 */
const tag = Math.random().toString(36).slice(2, 6);
const BARRA = `Barra ${tag}`;
const PATIO = `Patio ${tag}`;
const BAR_TABLE = `B${tag}1`;

async function ownAreas(page: Page): Promise<void> {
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
          areas: { id: string; location_id: string }[];
          tables: Record<string, unknown>[];
        };
        const [first] = body.areas;
        if (first === undefined) return response;
        const area = (id: string, name: string, sort: number) => ({
          id,
          location_id: first.location_id,
          name,
          sort_order: sort,
          is_active: true,
          version: 1,
        });
        body.areas.push(area(own.barra, own.barraName, 1000), area(own.patio, own.patioName, 1001));
        const table = (id: string, areaId: string, label: string, sort: number) => ({
          id,
          area_id: areaId,
          label,
          seats: 4,
          sort_order: sort,
          is_active: true,
          version: 1,
        });
        body.tables.push(
          table(own.t1, own.barra, own.barLabel, 1000),
          table(own.t2, own.barra, `${own.barLabel}b`, 1001),
          table(own.t3, own.patio, `P${own.tag}1`, 1002),
        );
        return new Response(JSON.stringify(body), {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      };
    },
    {
      tag,
      barra: crypto.randomUUID(),
      patio: crypto.randomUUID(),
      t1: crypto.randomUUID(),
      t2: crypto.randomUUID(),
      t3: crypto.randomUUID(),
      barraName: BARRA,
      patioName: PATIO,
      barLabel: BAR_TABLE,
    },
  );
}

const areas = (page: Page) => page.getByRole('group', { name: 'Áreas' });
const chip = (page: Page, name: string | RegExp) => areas(page).getByRole('button', { name });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

/** Every area chip is wholly on screen: no swipe, nothing cut at the edge. */
async function chipsVisible(page: Page): Promise<void> {
  const width = page.viewportSize()?.width ?? 0;
  const buttons = await areas(page).getByRole('button').all();
  expect(buttons.length).toBeGreaterThan(3);
  for (const button of buttons) {
    const box = await button.boundingBox();
    expect(box).not.toBeNull();
    expect((box?.x ?? -1) >= 0).toBe(true);
    expect((box?.x ?? 0) + (box?.width ?? 0) <= width).toBe(true);
  }
}

for (const [name, viewport] of [
  ['phone 390x844', { width: 390, height: 844 }],
  ['tablet 1024x768', { width: 1024, height: 768 }],
] as const) {
  test(`${name}: the chosen area is kept for the same sign-in and reset by a new one`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await ownAreas(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);
    await expect(tile(page, BAR_TABLE)).toHaveCount(1);
    await chipsVisible(page);

    await chip(page, new RegExp(`^${BARRA}`)).click();
    await expect(chip(page, new RegExp(`^${BARRA}`))).toHaveAttribute('aria-pressed', 'true');
    await expect(tile(page, `P${tag}1`)).toHaveCount(0);

    // Open the table and come back: Barra is still the chosen area.
    await tapTable(
      page,
      tile(page, BAR_TABLE),
      page.getByRole('region', { name: 'Menú', exact: true }),
    );
    await leaveOrder(page);
    await floorDrawn(page);
    await expect(chip(page, new RegExp(`^${BARRA}`))).toHaveAttribute('aria-pressed', 'true');
    await expect(tile(page, BAR_TABLE)).toHaveCount(1);
    await expect(tile(page, `P${tag}1`)).toHaveCount(0);
    await chipsVisible(page);

    // A new sign-in starts on every area.
    await lockTablet(page);
    await enter(page, 'Beto', '2222');
    await floorDrawn(page);
    await expect(chip(page, 'Todas las áreas')).toHaveAttribute('aria-pressed', 'true');
    await expect(chip(page, new RegExp(`^${BARRA}`))).toHaveAttribute('aria-pressed', 'false');
    await expect(tile(page, `P${tag}1`)).toHaveCount(1);
  });
}
