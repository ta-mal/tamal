import { expect, type Page, test } from './base';
import {
  backToTable,
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  openOrder,
  pairByLink,
  tapDish,
} from './helpers';
import { bottomEdge } from './shell-helpers';

/**
 * #1144 slice 2: the floor's tiles are whole, the dish sheet shows its quantity without
 * scrolling, a portrait tablet's menu has 3 columns, "Cambiar" is not cut, and a cashier's
 * Cobrar is in view on a short phone (docs/tamal/08-pos-design.md section 7).
 * `TAMAL_SHOTS=<folder>` also takes pictures (`TAMAL_SHOT_TAG` names them: before, after).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const OUT = process.env.TAMAL_SHOTS;
const TAG = process.env.TAMAL_SHOT_TAG ?? 'after';

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

async function shot(page: Page, name: string): Promise<void> {
  if (OUT === undefined) return;
  const size = page.viewportSize();
  await page.screenshot({
    path: `${OUT}/${TAG}-${String(size?.width)}x${String(size?.height)}-${name}.png`,
  });
}

/** Four plain dishes of this test's own; the person at their own table with the menu open. */
async function openTable(
  page: Page,
  who: { name: string; pin: string },
): Promise<{ label: string; names: string[] }> {
  const label = await giveOwnTable(page);
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const kitchen = ((await stations.json()) as { items: { id: string; name: string }[] }).items.find(
    (s) => s.name === 'Cocina',
  );
  const stamp = Math.random().toString(36).slice(2, 7);
  const names = ['Uno', 'Dos', 'Tres', 'Cuatro'].map((n) => `${n}${stamp}`);
  for (const name of names) {
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: first.id, price: 3500, station_id: kitchen?.id },
    });
    expect(made.ok()).toBe(true);
  }
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(stamp);
  return { label, names };
}

async function addDishes(page: Page, names: string[]): Promise<void> {
  for (const name of names) {
    await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
    await expect(page.locator('.pos-tline', { hasText: name })).toHaveCount(1);
  }
}

const WAITER = { name: 'Ana', pin: '3333' };
const CASHIER = { name: 'Beto', pin: '2222' };
const SIZES = [
  { width: 390, height: 844 },
  { width: 360, height: 640 },
  { width: 800, height: 1280 },
  { width: 1280, height: 800 },
];

/** Whole text and chips: nothing of a tile's contents runs outside the tile. */
async function clippedInside(page: Page, selector: string): Promise<string[]> {
  return page.locator(selector).evaluateAll((tiles) => {
    const found: string[] = [];
    for (const tile of tiles) {
      const box = tile.getBoundingClientRect();
      if (box.width === 0) continue;
      for (const el of tile.querySelectorAll('*')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        // The screen-reader-only spans are 1 px and clipped on purpose.
        if (getComputedStyle(el).clipPath !== 'none') continue;
        const out =
          r.left < box.left - 1 ||
          r.right > box.right + 1 ||
          r.top < box.top - 1 ||
          r.bottom > box.bottom + 1;
        const cut =
          el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible';
        if (out || cut) {
          found.push(`${el.getAttribute('class') ?? el.tagName}: ${el.textContent.slice(0, 24)}`);
        }
      }
    }
    return found;
  });
}

for (const size of SIZES) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test(`the floor's tiles are whole at ${tag}`, async ({ page }) => {
    await page.setViewportSize(size);
    const { names } = await openTable(page, WAITER);
    await addDishes(page, names);
    await page.getByRole('button', { name: /^Enviar/ }).click();
    await expect(page.locator('.pos-toast')).toBeVisible();
    await expect(page.locator('.pos-table.is-open')).not.toHaveCount(0);
    await page
      .locator('.pos-table.is-open')
      .first()
      .evaluate((el) => {
        el.scrollIntoView({ block: 'center' });
      });
    await shot(page, '10-floor-open');
    expect(await clippedInside(page, '.pos-table')).toEqual([]);
    // Each tile is a tap target of at least 48 px.
    for (const box of await page
      .locator('.pos-table')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))) {
      expect(box).toBeGreaterThanOrEqual(48);
    }
  });

  test(`the dish sheet shows the quantity and its button with no scrolling at ${tag}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const { names } = await openTable(page, WAITER);
    await addDishes(page, names.slice(0, 1));
    await openOrder(page);
    await page.getByRole('button', { name: `Cambiar ${String(names[0])}` }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();
    // The sheet slides up for 220 ms: measure it where it stops.
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
    await shot(page, '11-dish-sheet');
    const view = page.viewportSize();
    const stepper = await sheet.getByRole('group', { name: 'Cantidad' }).boundingBox();
    const save = await sheet.locator('.pos-submit').boundingBox();
    const body = await sheet.locator('.pos-sheet-body').boundingBox();
    expect(stepper).not.toBeNull();
    expect(body).not.toBeNull();
    // In view of the sheet's own scrolling box, not under its foot, with nothing scrolled.
    expect((stepper?.y ?? 0) + (stepper?.height ?? 0)).toBeLessThanOrEqual(
      (body?.y ?? 0) + (body?.height ?? 0) + 1,
    );
    expect(stepper?.y ?? 0).toBeGreaterThanOrEqual(body?.y ?? 0);
    expect((save?.y ?? 0) + (save?.height ?? 0)).toBeLessThanOrEqual(view?.height ?? 0);
    // #1775: a sheet as tall as it may be (its dish's allergen chips always there) stands at a
    // fraction of a px, and Firefox then reads a 48 px button as 47.99999: to the hundredth.
    const px = (value: number | undefined) => Math.round((value ?? 0) * 100) / 100;
    expect(px(save?.height)).toBeGreaterThanOrEqual(48);
    const more = await sheet.getByRole('button', { name: 'Más', exact: true }).boundingBox();
    expect(px(more?.width)).toBeGreaterThanOrEqual(48);
    expect(px(more?.height)).toBeGreaterThanOrEqual(48);
  });
}

for (const size of [
  { width: 800, height: 1280 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
]) {
  const tag = `${String(size.width)}x${String(size.height)}`;
  test(`"Cambiar" is whole on a sent-free line at ${tag}`, async ({ page }) => {
    await page.setViewportSize(size);
    const { names } = await openTable(page, WAITER);
    await addDishes(page, names.slice(0, 1));
    await openOrder(page);
    await shot(page, '12-line');
    const edit = page.getByRole('button', { name: `Cambiar ${String(names[0])}` });
    await expect(edit).toBeVisible();
    // Its word, when it shows one, is whole: nothing wider than the button, nothing clipped.
    const state = await edit.evaluate((el) => {
      const inner = [...el.children].map((c) => c.scrollWidth - c.clientWidth);
      return { over: el.scrollWidth - el.clientWidth, inner, text: el.textContent };
    });
    expect(state.over).toBeLessThanOrEqual(1);
    for (const extra of state.inner) expect(extra).toBeLessThanOrEqual(1);
    // On a tablet the word is there, whole.
    expect(state.text.trim()).toBe('Cambiar');
  });
}

test('a portrait tablet (800x1280) shows the menu in 3 columns', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 1280 });
  const { names } = await openTable(page, WAITER);
  await addDishes(page, names);
  await shot(page, '13-menu');
  const columns = await page
    .locator('.pos-items')
    .first()
    .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  expect(columns).toBe(3);
});

for (const size of [
  { width: 390, height: 667 },
  { width: 360, height: 640 },
]) {
  test(`a cashier's Cobrar is in view over the tab bar at ${String(size.width)}x${String(size.height)}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const { names } = await openTable(page, CASHIER);
    await addDishes(page, names);
    await shot(page, '14-cashier');
    await expectFootInView(page, [/^Enviar/, /^Cobrar/, 'Cuenta']);

    // Once everything is sent, "Todo enviado" takes Enviar's place and the foot is whole still.
    await page.getByRole('button', { name: /^Enviar/ }).click();
    await backToTable(page);
    await expect(page.locator('.pos-all-sent')).toBeVisible();
    await shot(page, '15-cashier-sent');
    await expectFootInView(page, [/^Cobrar/, 'Cuenta']);
    expect(await clippedInside(page, '.pos-ticket-actions')).toEqual([]);
    const sent = await page.locator('.pos-all-sent').boundingBox();
    const pay = await page.getByRole('button', { name: /^Cobrar/ }).boundingBox();
    // Side by side, not on top of each other.
    expect((sent?.x ?? 0) + (sent?.width ?? 0)).toBeLessThanOrEqual((pay?.x ?? 0) + 1);
  });
}

test('the guests chips of a new order are still there to tap on a short phone (360x640)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const { names } = await openTable(page, WAITER);
  await addDishes(page, names.slice(0, 1));
  const chips = page.getByRole('group', { name: /personas/i }).first();
  await expect(chips).toBeVisible();
  for (const chip of await chips.getByRole('button').all()) {
    const box = await chip.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0).toBeGreaterThan(8);
  }
});

/** Each named button is whole, over the tab bar, tappable (56 px for Enviar and Cobrar). */
async function expectFootInView(page: Page, names: (string | RegExp)[]): Promise<void> {
  const nav = await bottomEdge(page);
  for (const name of names) {
    const button = page.getByRole('button', { name, exact: typeof name === 'string' });
    const box = await button.boundingBox();
    expect(box, String(name)).not.toBeNull();
    expect((box?.y ?? 0) + (box?.height ?? 0), String(name)).toBeLessThanOrEqual(nav.y + 1);
    expect(box?.height ?? 0, String(name)).toBeGreaterThanOrEqual(
      typeof name === 'string' ? 48 : 56,
    );
    const hit = await button.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return top !== null && el.contains(top);
    });
    expect(hit, String(name)).toBe(true);
  }
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
}

for (const size of [
  { width: 800, height: 1280 },
  { width: 820, height: 1180 },
]) {
  test(`a portrait tablet's bottom panel keeps its foot in place when a dish lands at ${String(size.width)}x${String(size.height)}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const { names } = await openTable(page, CASHIER);
    await addDishes(page, names.slice(0, 1));
    const panel = () => page.getByRole('region', { name: 'Pedido', exact: true }).boundingBox();
    const before = await panel();
    const menuBox = await menu(page).boundingBox();
    // The panel is under the menu, the whole width, and its buttons are in view.
    expect((menuBox?.y ?? 0) + (menuBox?.height ?? 0)).toBeLessThanOrEqual((before?.y ?? 0) + 1);
    expect(before?.width ?? 0).toBeGreaterThan(size.width / 2);
    for (const name of [/^Enviar/, /^Cobrar/, 'Cuenta']) {
      const button = page.getByRole('button', { name, exact: typeof name === 'string' });
      await expect(button).toBeInViewport({ ratio: 1 });
      const box = await button.boundingBox();
      expect(box?.height ?? 0, String(name)).toBeGreaterThanOrEqual(
        typeof name === 'string' ? 48 : 56,
      );
    }
    const pay = await page.getByRole('button', { name: /^Cobrar/ }).boundingBox();
    await addDishes(page, names.slice(1, 3));
    // #1221: the panel is as tall as its lines need (up to 52 % of the screen) and grows upward:
    // its foot, Cobrar included, stays on the same pixels, so no button moves under a finger.
    const after = await panel();
    expect(after?.y ?? 0).toBeLessThanOrEqual((before?.y ?? 0) + 1);
    expect((after?.y ?? 0) + (after?.height ?? 0)).toBeCloseTo(
      (before?.y ?? 0) + (before?.height ?? 0),
      0,
    );
    expect(after?.x).toBe(before?.x);
    expect(after?.width).toBe(before?.width);
    expect(after?.height ?? 0).toBeLessThanOrEqual(size.height * 0.52 + 1);
    expect(await page.getByRole('button', { name: /^Cobrar/ }).boundingBox()).toEqual(pay);
  });
}
