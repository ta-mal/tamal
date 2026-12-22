import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';
import { withLocationLock } from './locationLock';

/**
 * #1201 (design 08 section 5.2, decision Q7): the seat strip "Mesa · 1 · 2 · 3 · 4" above the
 * order's lines, only when the location turns seats on (off by default). One tap on a seat and
 * every dish added after it goes to that seat: no tap per dish.
 *
 * The mock's one location is shared, so each test holds the location lock while seats are on or
 * while it checks that they are off, and puts the location back.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };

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

/** A plain dish no other run uses: one tap adds it. */
async function makeDish(page: Page): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const name = `Llano ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 5000, modifier_group_ids: [] },
  });
  expect(made.ok()).toBe(true);
  return name;
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const strip = (page: Page) => page.getByRole('group', { name: 'Asiento', exact: true });

async function openOrder(page: Page) {
  const label = await giveOwnTable(page);
  const dish = await makeDish(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  const face = menu(page).getByRole('button', { name: new RegExp(dish) });
  await expect(face).toBeVisible();
  const tile = page.locator('.pos-tile', { has: page.locator('.pos-item', { hasText: dish }) });
  return { face, tile, dish };
}

test('"Por asiento" splits the bill in one tap: one check per seat', async ({ page }) => {
  test.setTimeout(150_000); // the other browser may hold the location first
  await withLocationLock(async () => {
    const url = await locationUrl(page);
    await setSeats(page, url, true);
    try {
      const { face } = await openOrder(page);
      await strip(page).getByRole('button', { name: 'Asiento 1' }).click();
      await tapDish(face); // seat 1: $50.00
      await strip(page).getByRole('button', { name: 'Asiento 2' }).click();
      await tapDish(face);
      await tapDish(face); // seat 2: $100.00
      await expect(ticket(page).locator('.pos-tline')).toHaveCount(2, { timeout: 30_000 });
      await expect(ticket(page).locator('.pos-tline').nth(1)).toContainText('2 ×', {
        timeout: 30_000,
      });

      await page.getByRole('button', { name: 'Dividir cuenta' }).click(); // tap 1
      const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
      await expect(sheet.getByRole('button', { name: /^Por asiento/ })).toContainText('2 asientos');
      await sheet.getByRole('button', { name: /^Por asiento/ }).click(); // tap 2: it is split
      await expect(sheet).toBeHidden();

      const checks = page.getByRole('region', { name: 'Cuentas' }).getByRole('listitem');
      await expect(checks).toHaveCount(2);
      await expect(checks.nth(0)).toContainText('$50.00');
      await expect(checks.nth(1)).toContainText('$100.00');
      // #1321: the parts are the seats, not "Cuenta 1 de 2".
      await expect(checks.nth(0)).toContainText('Asiento 1');
      await expect(checks.nth(1)).toContainText('Asiento 2');
      await expect(checks.nth(0)).not.toContainText('Cuenta 1');

      // Opened again, the sheet says the split is the one by seat.
      await page
        .getByRole('button', { name: /^(Dividir|Cambiar división)/ })
        .first()
        .click();
      const again = page.getByRole('dialog', { name: 'Dividir cuenta' });
      await expect(again.getByRole('button', { name: /^Por asiento/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    } finally {
      await setSeats(page, url, false);
    }
  });
});

test('"Por asiento" with a dish for the whole table starts it on check 1 and says so', async ({
  page,
}) => {
  test.setTimeout(150_000); // the other browser may hold the location first
  await withLocationLock(async () => {
    const url = await locationUrl(page);
    await setSeats(page, url, true);
    try {
      const { face } = await openOrder(page);
      await tapDish(face); // no seat: for the whole table, $50.00
      await strip(page).getByRole('button', { name: 'Asiento 1' }).click();
      await tapDish(face); // seat 1: $50.00
      await strip(page).getByRole('button', { name: 'Asiento 2' }).click();
      await tapDish(face);
      await tapDish(face); // seat 2: $100.00
      // Each tap is a local write that lands later on a loaded runner: split only when all
      // four taps are on the order, or the sheet and the save see different dishes (#1345).
      const lines = ticket(page).locator('.pos-tline');
      await expect(lines).toHaveCount(3, { timeout: 30_000 });
      await expect(lines.nth(2)).toContainText('2 ×', { timeout: 30_000 });

      await page.getByRole('button', { name: 'Dividir cuenta' }).click();
      const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
      await sheet.getByRole('button', { name: /^Por asiento/ }).click();
      // Not saved yet: the sheet names the dish with no seat and waits for "Dividir".
      await expect(sheet).toContainText('Sin asiento:');
      await expect(sheet).toContainText('Empiezan en la cuenta 1');
      await sheet.getByRole('button', { name: 'Dividir', exact: true }).click();
      await expect(sheet).toBeHidden();

      const checks = page.getByRole('region', { name: 'Cuentas' }).getByRole('listitem');
      await expect(checks).toHaveCount(2);
      await expect(checks.nth(0)).toContainText('$100.00'); // seat 1 and the shared dish
      await expect(checks.nth(1)).toContainText('$100.00'); // seat 2

      // The person moves the shared dish to check 2, and seat 2's dishes to check 1, by hand and
      // saves that split...
      const reopen = () =>
        page
          .getByRole('button', { name: /^(Dividir|Cambiar división)/ })
          .first()
          .click();
      await reopen();
      const again = page.getByRole('dialog', { name: 'Dividir cuenta' });
      await again.getByRole('radio', { name: 'Por platillo' }).click();
      await again
        .getByRole('radiogroup', { name: /^Cuenta de / })
        .first() // the dish with no seat was the first one added
        .getByRole('radio', { name: 'Cuenta 2' })
        .click();
      await again
        .getByRole('radiogroup', { name: /^Cuenta de / })
        .nth(2)
        .getByRole('radio', { name: 'Cuenta 1' })
        .click();
      await again.getByRole('button', { name: 'Dividir', exact: true }).click();
      await expect(again).toBeHidden();
      await expect(checks.nth(0)).toContainText('$150.00');
      await expect(checks.nth(1)).toContainText('$50.00');

      // ...and "Por asiento" puts it back on check 1, as the sheet says it does.
      await reopen();
      const last = page.getByRole('dialog', { name: 'Dividir cuenta' });
      await last.getByRole('button', { name: /^Por asiento/ }).click();
      await expect(last).toContainText('Empiezan en la cuenta 1');
      await last.getByRole('button', { name: 'Dividir', exact: true }).click();
      await expect(last).toBeHidden();
      await expect(checks.nth(0)).toContainText('$100.00');
      await expect(checks.nth(1)).toContainText('$100.00');
    } finally {
      await setSeats(page, url, false);
    }
  });
});

test('on a phone the strip stays in reach and nothing scrolls sideways', async ({ page }) => {
  test.setTimeout(150_000); // the other browser may hold the location first
  await withLocationLock(async () => {
    const url = await locationUrl(page);
    await setSeats(page, url, true);
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      const { face } = await openOrder(page);
      await strip(page).getByRole('button', { name: 'Asiento 2' }).click();
      await tapDish(face);
      await expect(strip(page)).toBeInViewport();
      await expect(page.getByRole('button', { name: /^Enviar/ })).toBeInViewport();
      for (const chip of await strip(page).getByRole('button').all()) {
        const box = await chip.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
        // Every chip of a strip of four is in view without scrolling the row.
        expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
      }
      const wide = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(wide).toBe(false);
      const out = process.env.TAMAL_SHOTS;
      if (out !== undefined) await page.screenshot({ path: `${out}/seat-strip-phone.png` });
    } finally {
      await setSeats(page, url, false);
    }
  });
});

test('a location with seats off (the default) shows no seat strip', async ({ page }) => {
  test.setTimeout(150_000); // the other browser may hold the location first
  await withLocationLock(async () => {
    await setSeats(page, await locationUrl(page), false);
    const { face } = await openOrder(page);
    await tapDish(face);
    await expect(ticket(page).locator('.pos-tline')).toHaveCount(1);
    await expect(strip(page)).toHaveCount(0);
    await expect(ticket(page)).not.toContainText('Asiento');
  });
});

test('one tap on a seat, then each dish is one tap and goes to that seat', async ({ page }) => {
  test.setTimeout(150_000); // the other browser may hold the location first
  await withLocationLock(async () => {
    const url = await locationUrl(page);
    await setSeats(page, url, true);
    try {
      const { face, tile } = await openOrder(page);
      await expect(strip(page).getByRole('button')).toHaveText(['Mesa', '1', '2', '3', '4', '+']);
      await expect(
        strip(page).getByRole('button', { name: 'Toda la mesa, sin asiento' }),
      ).toHaveAttribute('aria-pressed', 'true');

      await strip(page).getByRole('button', { name: 'Asiento 2' }).click(); // tap 1
      await tapDish(face); // tap 2: first dish, on seat 2
      const lines = ticket(page).locator('.pos-tline');
      await expect(lines).toHaveCount(1);
      await expect(lines.first()).toContainText('Asiento 2');
      await tapDish(face); // tap 3: one more for the same seat joins the line
      await expect(lines).toHaveCount(1);
      await expect(lines.first()).toContainText('2 ×');

      await strip(page).getByRole('button', { name: 'Asiento 3' }).click(); // tap 4
      await tapDish(face); // tap 5: a second line, for seat 3
      await expect(lines).toHaveCount(2);
      await expect(lines.nth(1)).toContainText('Asiento 3');

      // The Nota sheet adds the dish to the seat chosen, with no seat tap of its own.
      await tile.getByRole('button', { name: 'Nota' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Empacar' }).click();
      await expect(lines).toHaveCount(3);
      await expect(lines.nth(2)).toContainText('Empacar');
      await expect(lines.nth(2)).toContainText('Asiento 3');

      // "+" opens a fifth seat and chooses it; "Mesa" goes back to no seat.
      await strip(page).getByRole('button', { name: 'Otro asiento' }).click();
      await expect(strip(page).getByRole('button', { name: 'Asiento 5' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await strip(page).getByRole('button', { name: 'Toda la mesa, sin asiento' }).click();
      await tapDish(face);
      await expect(lines).toHaveCount(4);
      await expect(lines.nth(3)).not.toContainText('Asiento');
    } finally {
      await setSeats(page, url, false);
    }
  });
});
