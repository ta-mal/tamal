import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, openOrder, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1144: the waiter's phone (390x844) is the design's phone layout (docs/tamal/08-pos-design.md
 * section 7), not the tablet page stacked: the order's foot (total, Enviar, Cuenta) is a bar
 * that is always in view, the lines have room for several rows, and the head is compact.
 * `TAMAL_SHOTS=<folder>` also takes pictures (`TAMAL_SHOT_TAG` names them: before, after).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const OUT = process.env.TAMAL_SHOTS;
const TAG = process.env.TAMAL_SHOT_TAG ?? 'after';
const PHONE = { width: 390, height: 844 };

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

/** Four plain dishes of this test's own, and the waiter at their own table with the menu open. */
async function openTable(
  page: Page,
  who: { name: string; pin: string } = { name: 'Ana', pin: '3333' },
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
  // What the native shell does: a driver that prints every ticket.
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  await keepSalesOnTablet(page);
  await pairByLink(page);
  // The default is a waiter: Enviar and Cuenta in the foot, no Cobrar.
  await enter(page, who.name, who.pin);
  await shot(page, '01-floor');
  await table(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(stamp);
  return { label, names };
}

async function addDishes(page: Page, names: string[]): Promise<void> {
  for (const name of names) {
    await menu(page)
      .getByRole('button', { name: new RegExp(name) })
      .click();
    await expect(page.locator('.pos-tline', { hasText: name })).toHaveCount(1);
  }
}

test.describe('the waiter phone (390x844)', () => {
  test.use({ viewport: PHONE });

  test('Enviar and Cuenta are in view at the bottom with no scrolling, over several lines', async ({
    page,
  }) => {
    const { names } = await openTable(page);
    await shot(page, '02-menu');
    await addDishes(page, names);
    await shot(page, '03-lines');

    // Nothing to scroll to: the page itself does not move.
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    const send = page.getByRole('button', { name: /^Enviar/ });
    const bill = page.getByRole('button', { name: 'Cuenta', exact: true });
    for (const button of [send, bill]) {
      const box = await button.boundingBox();
      expect(box).not.toBeNull();
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(PHONE.height);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
    }
    // They are not hidden under another bar: the element at their centre is the button itself.
    for (const button of [send, bill]) {
      const hit = await button.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return top !== null && el.contains(top);
      });
      expect(hit).toBe(true);
    }

    // #1144 slice 3 (design section 7): the ticket is a bar, so the menu has most of the screen
    // (it was 136 px under a ticket with lines) and the lines are one tap away, in a sheet.
    await expect(page.locator('.pos-ticket-scroll')).toBeHidden();
    const menuBox = await menu(page).boundingBox();
    expect(menuBox?.height ?? 0).toBeGreaterThanOrEqual(300);
    const bar = page.getByRole('button', { name: /^Ver pedido/ });
    await expect(bar).toContainText('4 sin enviar');
    await expect(bar).toContainText('$140.00');
    await bar.click();
    await shot(page, '03b-sheet');
    // The lines have room for at least two rows at once (most of each in view).
    const scroll = await page.locator('.pos-ticket-scroll').boundingBox();
    expect(scroll?.height ?? 0).toBeGreaterThanOrEqual(185);
    const rows = await page.locator('.pos-tline').evaluateAll((els, area) => {
      const box = area as { y: number; height: number };
      return els.filter((el) => {
        const r = el.getBoundingClientRect();
        const shown = Math.min(r.bottom, box.y + box.height) - Math.max(r.top, box.y);
        return shown >= r.height / 2;
      }).length;
    }, scroll);
    expect(rows).toBeGreaterThanOrEqual(2);
    // Escape closes the sheet and the bar is back.
    await page.keyboard.press('Escape');
    await expect(page.locator('.pos-ticket-scroll')).toBeHidden();
    await expect(bar).toBeVisible();
    // The focus went into the sheet when it opened and is back on the bar now.
    await expect(bar).toBeFocused();

    // The head is compact: the menu starts in the top third of the screen.
    const search = await menu(page).getByRole('searchbox').boundingBox();
    expect(search?.y ?? 999).toBeLessThan(PHONE.height / 3);

    // Sending leaves the "enviado" notice clear of the way back to the tables.
    await send.click();
    const toast = page.locator('.pos-toast');
    await expect(toast).toBeVisible();
    await shot(page, '04-sent');
    const nav = await navigation(page).boundingBox();
    const note = await toast.boundingBox();
    expect(nav).not.toBeNull();
    expect((note?.y ?? 0) + (note?.height ?? 0)).toBeLessThanOrEqual((nav?.y ?? 0) + 1);
  });

  test('a person who can charge keeps Cobrar over the tab bar too, and the head buttons are 48 px', async ({
    page,
  }) => {
    const { names } = await openTable(page, { name: 'Beto', pin: '2222' });
    await addDishes(page, names);
    const pay = page.getByRole('button', { name: /^Cobrar/ });
    await expect(pay).toBeVisible();
    const box = await pay.boundingBox();
    const nav = await navigation(page).boundingBox();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual((nav?.y ?? 0) + 1);
    // Nothing runs over the menu: the ticket starts below it.
    const menuBox = await menu(page).boundingBox();
    const card = await page.getByRole('region', { name: 'Pedido', exact: true }).boundingBox();
    expect((menuBox?.y ?? 0) + (menuBox?.height ?? 0)).toBeLessThanOrEqual((card?.y ?? 0) + 1);
    for (const name of ['Volver a las mesas', 'Mover o unir', 'Cancelar cuenta']) {
      const head = await page.getByRole('button', { name }).first().boundingBox();
      expect(head?.width ?? 0, name).toBeGreaterThanOrEqual(48);
      expect(head?.height ?? 0, name).toBeGreaterThanOrEqual(48);
    }
  });

  test('a short phone (390x667) still has Enviar and Cuenta over the tab bar', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 667 });
    const { names } = await openTable(page);
    await addDishes(page, names);
    const nav = await navigation(page).boundingBox();
    for (const name of [/^Enviar/, 'Cuenta']) {
      const button = page.getByRole('button', { name, exact: typeof name === 'string' });
      const box = await button.boundingBox();
      expect((box?.y ?? 0) + (box?.height ?? 0), String(name)).toBeLessThanOrEqual(
        (nav?.y ?? 0) + 1,
      );
    }
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  for (const size of [
    { width: 390, height: 667, who: { name: 'Beto', pin: '2222' } },
    { width: 360, height: 640, who: undefined },
    { width: 360, height: 640, who: { name: 'Beto', pin: '2222' } },
  ]) {
    test(`the foot stays over the tab bar at ${String(size.width)}x${String(size.height)}${size.who ? ' with Cobrar' : ''}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      const { names } = await openTable(page, size.who);
      await addDishes(page, names);
      const nav = await navigation(page).boundingBox();
      // A cashier's Cobrar sits beside Enviar (#1144 slice 2), so it never leaves either.
      const foot = size.who ? [/^Enviar/, 'Cuenta', /^Cobrar/] : [/^Enviar/, 'Cuenta'];
      for (const name of foot) {
        const button = page.getByRole('button', { name, exact: typeof name === 'string' });
        const box = await button.boundingBox();
        expect((box?.y ?? 0) + (box?.height ?? 0), String(name)).toBeLessThanOrEqual(
          (nav?.y ?? 0) + 1,
        );
      }
    });
  }

  test('Enviar from the open sheet closes it, and the "enviado" notice shows over the screen', async ({
    page,
  }) => {
    const { names } = await openTable(page);
    await addDishes(page, names.slice(0, 2));
    await openOrder(page);
    await expect(page.getByRole('button', { name: 'Cerrar pedido' })).toBeFocused();
    await page
      .locator('.pos-ticket')
      .getByRole('button', { name: /^Enviar/ })
      .click();
    // Not the "1 × ... en el pedido" notice (#1174) of the dishes just added.
    const toast = page.getByTestId('sent-toast').locator('.pos-toast');
    await expect(toast).toBeVisible();
    await expect(page.locator('.pos-ticket-scrim')).toHaveCount(0);
    // Nothing is over the notice: the element at its centre is the notice itself.
    const hit = await toast.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return top !== null && el.contains(top);
    });
    expect(hit).toBe(true);
  });

  test('a sent line shows Anular inside the lines box, and the bar stays put', async ({ page }) => {
    const { names } = await openTable(page);
    await addDishes(page, names.slice(0, 3));
    await page.getByRole('button', { name: /^Enviar/ }).click();
    await page.getByTestId('sent-toast').getByRole('button', { name: 'Volver a la mesa' }).click();
    await openOrder(page);
    const void_ = page.getByRole('button', { name: /^Anular/ }).first();
    await expect(void_).toBeVisible();
    await shot(page, '05-sent-lines');
    const scroll = await page.locator('.pos-ticket-scroll').boundingBox();
    const at = await void_.boundingBox();
    expect(scroll).not.toBeNull();
    expect(at?.y ?? 0).toBeGreaterThanOrEqual(scroll?.y ?? 0);
    expect((at?.y ?? 0) + (at?.height ?? 0)).toBeLessThanOrEqual(
      (scroll?.y ?? 0) + (scroll?.height ?? 0) + 1,
    );
    expect(at?.height ?? 0).toBeGreaterThanOrEqual(44);
    const bill = await page.getByRole('button', { name: 'Cuenta', exact: true }).boundingBox();
    expect((bill?.y ?? 0) + (bill?.height ?? 0)).toBeLessThanOrEqual(PHONE.height);
  });
});

for (const size of [
  { width: 800, height: 1280 },
  { width: 1280, height: 800 },
]) {
  test(`pictures at ${String(size.width)}x${String(size.height)}`, async ({ page }) => {
    test.skip(OUT === undefined, 'Set TAMAL_SHOTS to a folder to take pictures');
    await page.setViewportSize(size);
    const { names } = await openTable(page);
    await shot(page, '02-menu');
    await addDishes(page, names);
    await shot(page, '03-lines');
    await page.getByRole('button', { name: /^Enviar/ }).click();
    await expect(page.locator('.pos-toast')).toBeVisible();
    await shot(page, '04-sent');
  });
}
