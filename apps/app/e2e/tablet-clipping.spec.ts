import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * #1163: on a landscape tablet the category tabs are a whole row (not a sliver under the search
 * box) and a line's buttons (Descuento, Cambiar, the bin) sit whole inside the lines' box, not cut
 * at its bottom edge, with Cobrar still in view (#953). The line is the hard case of the blind
 * test: a required option and a ready-made note under the name.
 * `TAMAL_SHOTS=<folder>` also takes pictures (`TAMAL_SHOT_TAG` names them: before, after).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const OUT = process.env.TAMAL_SHOTS;
const TAG = process.env.TAMAL_SHOT_TAG ?? 'after';
const SIZES = [
  { width: 1280, height: 800 },
  { width: 1180, height: 820 },
  { width: 1024, height: 768 },
  { width: 800, height: 1280 },
];

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

async function shot(page: Page, name: string): Promise<void> {
  if (OUT === undefined) return;
  const size = page.viewportSize();
  await page.screenshot({
    path: `${OUT}/${TAG}-${String(size?.width)}x${String(size?.height)}-${name}.png`,
  });
}

async function post(page: Page, path: string, data: unknown): Promise<{ id: string }> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
  return (await answer.json()) as { id: string };
}

/** A dish with a required tortilla, in its own category's neighbour, at this test's own table. */
async function start(page: Page): Promise<string> {
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const stamp = Math.random().toString(36).slice(2, 7);
  const group = await post(page, '/menu/modifier-groups', {
    name: `Tortilla ${stamp}`,
    min_select: 1,
    max_select: 1,
    options: [{ name: 'Maíz', price_delta: 0 }],
  });
  const name = `Pastor ${stamp}`;
  await post(page, '/menu/items', {
    name,
    category_id: first.id,
    price: 6500,
    modifier_group_ids: [group.id],
  });
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  return name;
}

/** The dish with a note and its tortilla: the line that has the most rows under its name. */
async function addDish(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  const box = page.locator('.pos-tile', { has: page.locator('.pos-item', { hasText: name }) });
  await box.getByRole('button', { name: 'Nota' }).click();
  const sheet = page.getByRole('dialog', { name });
  await sheet.getByRole('button', { name: 'Bien dorado' }).click();
  await sheet.getByLabel(/^Maíz/).click();
  await expect(sheet).toBeHidden();
  await expect(ticket(page).locator('.pos-tline')).toHaveCount(1);
  await menu(page).getByRole('button', { name: 'Borrar búsqueda' }).click();
}

/** `inner` lies whole inside `outer` (a pixel of rounding allowed). */
async function expectInside(inner: Locator, outer: Locator, what: string): Promise<void> {
  const a = await inner.boundingBox();
  const b = await outer.boundingBox();
  expect(a, what).not.toBeNull();
  expect(b, what).not.toBeNull();
  expect(a?.y ?? 0, `${what}: top`).toBeGreaterThanOrEqual((b?.y ?? 0) - 1);
  expect((a?.y ?? 0) + (a?.height ?? 0), `${what}: bottom`).toBeLessThanOrEqual(
    (b?.y ?? 0) + (b?.height ?? 0) + 1,
  );
  expect(a?.x ?? 0, `${what}: left`).toBeGreaterThanOrEqual((b?.x ?? 0) - 1);
  expect((a?.x ?? 0) + (a?.width ?? 0), `${what}: right`).toBeLessThanOrEqual(
    (b?.x ?? 0) + (b?.width ?? 0) + 1,
  );
}

for (const size of SIZES) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test(`the category tabs are a whole row and the line's buttons are whole at ${tag}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const name = await start(page);
    await addDish(page, name);
    await shot(page, 'order');

    // The tabs: the row is as tall as its chips (48 px to tap), each chip whole inside it.
    const cats = menu(page).getByRole('group', { name: 'Categorías' });
    const row = await cats.boundingBox();
    expect(row?.height ?? 0).toBeGreaterThanOrEqual(48);
    await expectInside(cats.getByRole('button').first(), cats, 'the first category tab');
    // #1928: every chip's height in one read of the page. Other tests' categories come and go on
    // the shared menu: a list taken first and measured chip by chip could name a chip that had
    // just left (Firefox then waited 83 s for it, Chromium read no box).
    const heights = await cats.evaluate((el) =>
      Array.from(el.querySelectorAll('button'), (chip) => chip.getBoundingClientRect().height),
    );
    expect(heights.length).toBeGreaterThan(1);
    for (const height of heights) expect(height).toBeGreaterThanOrEqual(44);
    // The row does not scroll up or down inside itself.
    expect(await cats.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);

    // The line: its buttons whole inside the lines' box, which needs no scrolling for one line.
    const lines = page.locator('.pos-ticket-scroll');
    const line = ticket(page).locator('.pos-tline');
    for (const button of [
      line.getByRole('button', { name: /^Descuento/ }),
      line.getByRole('button', { name: /^Cambiar/ }),
      line.getByRole('button', { name: /^Quitar Pastor/ }),
    ]) {
      await expectInside(button, lines, 'a line button');
      await expectInside(button, line, 'a line button in its line');
    }
    expect(await lines.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);

    // Cobrar is still in view (#953).
    const view = page.viewportSize();
    const pay = await page.getByRole('button', { name: /^Cobrar/ }).boundingBox();
    expect((pay?.y ?? 0) + (pay?.height ?? 0)).toBeLessThanOrEqual(view?.height ?? 0);
    expect(pay?.height ?? 0).toBeGreaterThanOrEqual(56);
  });
}
