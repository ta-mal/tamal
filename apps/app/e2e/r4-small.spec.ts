import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import { enter, floorDrawn, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * Blind-test round 4, four small fixes: the "1 × X en el pedido" notice covers no control (#1218),
 * a phone's floor puts the tables first and the guests row leaves the bar once a number is chosen
 * (#1219), a portrait tablet's menu gets the room the order does not need (#1221), and the extras
 * sheet says what a tap does (#1222). `TAMAL_SHOTS=<folder>` takes pictures (`TAMAL_SHOT_TAG`
 * names them). The mock is shared and never reset: own dishes, own tables.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const OUT = process.env.TAMAL_SHOTS;
const TAG = process.env.TAMAL_SHOT_TAG ?? 'after';
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const PHONES = [
  { width: 390, height: 844 },
  { width: 390, height: 667 },
  { width: 360, height: 640 },
];
const BIG = [
  { width: 800, height: 1280 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
];

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

async function shot(page: Page, name: string): Promise<void> {
  if (OUT === undefined) return;
  const size = page.viewportSize();
  await page.screenshot({
    path: `${OUT}/${TAG}-${String(size?.width)}x${String(size?.height)}-${name}.png`,
  });
}

async function settled(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))),
  );
}

async function post(page: Page, path: string, data: unknown): Promise<{ id: string }> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
  return (await answer.json()) as { id: string };
}

/** `count` plain dishes and one with an optional extra, all of a name no other run uses. */
async function makeDishes(page: Page, count: number) {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const extras = await post(page, '/menu/modifier-groups', {
    name: unique('Extras'),
    min_select: 0,
    max_select: 3,
    options: [
      { name: 'Extra queso', price_delta: 1500 },
      { name: 'Extra aguacate', price_delta: 2000 },
    ],
  });
  const plain: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const name = unique('Costilla');
    await post(page, '/menu/items', { name, category_id: first.id, price: 21000 });
    plain.push(name);
  }
  const withExtras = unique('Gringa');
  await post(page, '/menu/items', {
    name: withExtras,
    category_id: first.id,
    price: 9000,
    modifier_group_ids: [extras.id],
  });
  return { plain, withExtras };
}

/** Signs in on a screen of `size` and ends on the floor. */
async function toFloor(page: Page, size: { width: number; height: number }): Promise<string> {
  await page.setViewportSize(size);
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await floorDrawn(page); // the tables come from the first download (#1345)
  return label;
}

async function addDish(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(
    menu(page)
      .getByRole('button', { name: new RegExp(name) })
      .first(),
  );
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
async function box(el: Locator): Promise<Box> {
  return el.evaluate((node) => {
    const r = node.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  });
}
const meets = (a: Box, b: Box) =>
  a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;

/** True when the point at the middle of `el` belongs to `el` (nothing lies over it). */
async function onTop(el: Locator): Promise<boolean> {
  return el.evaluate((node) => {
    const r = node.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && node.contains(hit);
  });
}

for (const size of [...PHONES, ...BIG]) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test(`the notice after a tap covers no control and Deshacer works at ${tag} (#1218)`, async ({
    page,
  }) => {
    const dishes = await makeDishes(page, 1);
    const label = await toFloor(page, size);
    await table(page, label).click();
    await addDish(page, dishes.plain[0] ?? '');
    const toast = page.getByTestId('added-toast').locator('.pos-toast');
    await expect(toast).toBeVisible();
    await settled(page);
    await shot(page, '10-notice');
    const controls: Record<string, Locator> = {
      search: menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }),
      categories: menu(page).getByRole('group', { name: 'Categorías' }),
      header: page.locator('.pos-order-head'),
      // #1287 round 9: the notice lies in the order's own chrome (over the phone's bar or at the
      // top of the ticket's lines), so the ticket's buttons are what it must not cover.
      ticketButtons: page.locator('.pos-ticket-actions'),
      sidebar: page.locator('.rail, .tabbar').locator('visible=true').first(),
    };
    const lies = async (when: string) => {
      const over = await box(toast);
      for (const [name, control] of Object.entries(controls)) {
        if ((await control.count()) === 0) continue;
        expect(meets(over, await box(control)), `${when}: the notice lies over the ${name}`).toBe(
          false,
        );
      }
    };
    await lies('shown');
    // A screen that changes size while it is up (a keyboard, a turn) moves it with the order.
    await page.setViewportSize({ width: size.width, height: size.height + 60 });
    await expect
      .poll(async () => {
        const over = await box(toast);
        const bar = await box(page.locator('.pos-ticket-actions'));
        return over.bottom <= size.height + 60 && !meets(over, bar);
      })
      .toBe(true);
    await lies('resized');
    // The notice stays inside the screen, and its button is whole.
    const undo = toast.getByRole('button', { name: 'Deshacer' });
    await expect(undo).toBeInViewport({ ratio: 1 });
    expect(await onTop(undo)).toBe(true);
    await undo.click();
    await expect(toast).toHaveCount(0);
  });
}

for (const size of PHONES) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test(`the floor shows tables first and its last row clears the tabs at ${tag} (#1219)`, async ({
    page,
  }) => {
    await toFloor(page, size);
    await expect(page.locator('.pos-table').first()).toBeVisible();
    await settled(page);
    await shot(page, '20-floor');
    const first = await box(page.locator('.pos-table').first());
    const tabs = await box(page.locator('.tabbar'));
    expect(first.top, 'the first table starts in the top 60%').toBeLessThanOrEqual(
      size.height * 0.6,
    );
    expect(first.bottom, 'the first table is whole above the tab bar').toBeLessThanOrEqual(
      tabs.top,
    );
    // Scrolled to the end, what the floor ends with is whole above the tab bar; the last tile
    // (the mock is shared: other lists may follow it) scrolled to the bottom receives a tap.
    await page.locator('.panel').evaluate((panel) => {
      panel.scrollTop = panel.scrollHeight;
    });
    await settled(page);
    await shot(page, '21-floor-end');
    expect((await box(page.locator('.pos-floor'))).bottom).toBeLessThanOrEqual(tabs.top + 0.5);
    const last = page.locator('.pos-table').last();
    await last.evaluate((tile) => {
      tile.scrollIntoView({ block: 'end' });
    });
    await settled(page);
    expect((await box(last)).bottom).toBeLessThanOrEqual(tabs.top + 0.5);
    expect(await onTop(last)).toBe(true);
  });

  test(`the guests row leaves the bar once a number is chosen at ${tag} (#1219)`, async ({
    page,
  }) => {
    const dishes = await makeDishes(page, 1);
    const label = await toFloor(page, size);
    await table(page, label).click();
    const guests = page.getByRole('group', { name: '¿Cuántas personas?' });
    await expect(guests).toBeVisible();
    await addDish(page, dishes.plain[0] ?? '');
    await expect(page.locator('.pos-ticket-bar')).toBeVisible();
    // The "added" notice takes its band above the bar a moment after the dish lands (#1306): the
    // bar's place is read once it has, or the row's gain below is measured against a moving bar.
    await expect(page.getByTestId('added-toast').locator('.pos-toast')).toBeVisible();
    await settled(page);
    const before = (await box(page.locator('.pos-ticket'))).top;
    await guests.getByRole('button', { name: '3 personas' }).click();
    await settled(page);
    await shot(page, '30-guests-chosen');
    await expect(guests).toBeHidden();
    // The room it gave goes to the menu: the bar is lower on the screen than it was.
    expect((await box(page.locator('.pos-ticket'))).top).toBeGreaterThan(before + 20);
    // Focus does not fall to the page: it is on the bar's button, which opens the sheet.
    await expect(page.locator('.pos-ticket-bar')).toBeFocused();
    // The sheet still has it, to change the number.
    await page.locator('.pos-ticket-bar').click();
    await expect(guests).toBeVisible();
    await expect(guests.getByRole('button', { name: '3 personas' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
}

test('portrait 800x1280: a short order leaves three whole menu rows, Nota included; four lines fit (#1221)', async ({
  page,
}) => {
  const dishes = await makeDishes(page, 4);
  const label = await toFloor(page, { width: 800, height: 1280 });
  await table(page, label).click();
  const search = menu(page).getByRole('searchbox', { name: 'Buscar en el menú' });
  const tiles = menu(page).locator('.pos-items > li');
  const send = page.getByRole('button', { name: /^Enviar/ });
  const lines = page.locator('.pos-ticket-scroll .pos-tline');

  const rowsWhole = async (why: string) => {
    // Round 8 (#1306): the "added" notice takes its band from the menu while it shows, instead of
    // lying over a row; the three rows are read once it has gone.
    await expect(page.getByTestId('added-toast').locator('.pos-toast')).toBeHidden({
      timeout: 15_000,
    });
    await search.fill('');
    // "Lo más pedido" holds only what the shared mock sold so far (as few as 7 tiles once other
    // specs have sold), so the rows are read in a category with a full menu.
    await menu(page).locator('.pos-cats .pos-chip:not([data-tab="top"])').first().click();
    await expect(tiles.nth(8)).toBeAttached();
    await settled(page);
    const pane = await box(menu(page));
    // Row 3 (tiles 6 to 8): every Nota button is whole inside the menu, with no inner scroll.
    for (const i of [6, 7, 8]) {
      const nota = tiles.nth(i).getByRole('button', { name: /^Nota/ });
      expect((await box(nota)).bottom, `${why}: Nota of tile ${String(i)}`).toBeLessThanOrEqual(
        pane.bottom,
      );
      expect(await onTop(nota)).toBe(true);
    }
  };

  await addDish(page, dishes.plain[0] ?? '');
  await expect(lines).toHaveCount(1);
  await rowsWhole('one line');
  await shot(page, '40-portrait-one-line');

  for (const name of dishes.plain.slice(1)) await addDish(page, name);
  await expect(lines).toHaveCount(4);
  await search.fill('');
  await settled(page);
  await shot(page, '41-portrait-four-lines');
  // The order keeps its foot whole and in view, with its four lines all inside its scroll.
  await expect(send).toBeInViewport({ ratio: 1 });
  expect(await onTop(send)).toBe(true);
  const scroller = await box(page.locator('.pos-ticket-scroll'));
  for (let i = 0; i < 4; i += 1) {
    const line = await box(lines.nth(i));
    expect(line.bottom, `line ${String(i)} is in view`).toBeLessThanOrEqual(scroller.bottom + 0.5);
    expect(line.top, `line ${String(i)} is in view`).toBeGreaterThanOrEqual(scroller.top - 0.5);
  }
  // The foot sits on the bottom edge of the screen, whatever the lines.
  expect((await box(page.locator('.pos-ticket'))).bottom).toBeGreaterThan(1250);
});

for (const size of [{ width: 1280, height: 800 }]) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test(`the extras sheet says what a tap does and more can follow at ${tag} (#1222)`, async ({
    page,
  }) => {
    const dishes = await makeDishes(page, 0);
    const label = await toFloor(page, size);
    await table(page, label).click();
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dishes.withExtras);
    await menu(page).getByRole('button', { name: '+ Extras' }).first().click();
    const sheet = page.getByRole('dialog', { name: new RegExp(dishes.withExtras) });
    await expect(sheet).toBeVisible();
    await shot(page, '50-extras');
    // Before a pick the button says what a tap on an extra does, not "Elige un extra".
    const button = sheet.getByRole('button', { name: 'Toca un extra para agregarlo' });
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    // The sheet says that more can follow.
    await expect(sheet).toContainText('después puedes sumar otro');
    await sheet.getByLabel(/^Extra queso/).click();
    await expect(sheet).toBeHidden();
    const added = page.getByTestId('added-toast');
    await expect(added).toContainText(`${dishes.withExtras} + Extra queso en el pedido`);
    await added.getByRole('button', { name: 'Otro extra' }).click();
    await expect(sheet).toBeVisible();
  });
}
