import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink } from './helpers';

/**
 * #1191 and #1190: on a landscape tablet the ticket shows several order lines (a waiter checks the
 * order at a glance), with the guest chips, the strips, the send notice and the foot all in view,
 * and a split table's part label never prints over Cobrar. The mock is shared and never reset:
 * every dish has a name no other run uses and every test sells on a table of its own.
 * `TAMAL_SHOTS=<folder>` also takes pictures (`TAMAL_SHOT_TAG` names them: before, after).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const OUT = process.env.TAMAL_SHOTS;
const TAG = process.env.TAMAL_SHOT_TAG ?? 'after';
const SIZES = [
  { width: 1280, height: 800 },
  { width: 1024, height: 768 },
];

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const checks = (page: Page) => page.getByRole('region', { name: 'Cuentas' });

async function shot(page: Page, name: string): Promise<void> {
  if (OUT === undefined) return;
  const size = page.viewportSize();
  await page.screenshot({
    path: `${OUT}/${TAG}-${String(size?.width)}x${String(size?.height)}-${name}.png`,
  });
}

/**
 * A table of its own with `count` dishes of `price` centavos on its order (the first two on
 * different stations, so a tablet with no printer has two notices to give after Enviar).
 */
async function seat(
  page: Page,
  size: { width: number; height: number },
  count: number,
  price = 3500,
): Promise<string[]> {
  await page.setViewportSize(size);
  const label = await giveOwnTable(page);
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const bar = list.find((s) => s.name === 'Barra');
  if (category === undefined || kitchen === undefined || bar === undefined) {
    throw new Error('The demo has no categories and no Cocina and Barra stations.');
  }
  const stamp = Math.random().toString(36).slice(2, 7);
  const names: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const name = `Plato${String(i + 1)}${stamp}`;
    names.push(name);
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: {
        name,
        category_id: category.id,
        price,
        station_id: i % 2 === 0 ? kitchen.id : bar.id,
      },
    });
    expect(made.ok()).toBe(true);
  }
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  for (const name of names) {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await menu(page)
      .getByRole('button', { name: new RegExp(name) })
      .click();
  }
  await expect(ticket(page).locator('.pos-tline')).toHaveCount(count);
  return names;
}

/** How many lines lie whole inside the lines' box, with the box scrolled to its top. */
async function wholeLines(page: Page): Promise<number> {
  return page.evaluate(() => {
    const box = document.querySelector('.pos-ticket-scroll');
    if (box === null) return 0;
    box.scrollTop = 0;
    const view = box.getBoundingClientRect();
    return [...box.querySelectorAll('.pos-tline:not(.is-voided)')].filter((line) => {
      const r = line.getBoundingClientRect();
      return r.top >= view.top - 1 && r.bottom <= view.bottom + 1;
    }).length;
  });
}

/** The ticket's foot is in the window and nothing in it overlaps the next thing. */
async function expectFootWhole(page: Page): Promise<void> {
  const view = page.viewportSize();
  const geometry = await page.evaluate(() => {
    const rect = (el: Element | null) => el?.getBoundingClientRect() ?? null;
    const buttons = [...document.querySelectorAll('.pos-ticket-actions button')].map((b) => {
      const r = b.getBoundingClientRect();
      return { name: b.textContent, top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    });
    const lines = rect(document.querySelector('.pos-ticket-scroll'));
    const foot = rect(document.querySelector('.pos-ticket-foot'));
    return { buttons, linesBottom: lines?.bottom ?? 0, footTop: foot?.top ?? 0 };
  });
  expect(geometry.buttons.length).toBeGreaterThan(0);
  for (const b of geometry.buttons) {
    expect(b.bottom, `${b.name} is in the window`).toBeLessThanOrEqual(view?.height ?? 0);
  }
  expect(geometry.linesBottom, 'the lines end above the foot').toBeLessThanOrEqual(
    geometry.footTop + 1,
  );
}

for (const size of SIZES) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test.describe(`the ticket at ${tag} (#1191)`, () => {
    test('five new dishes: at least four lines whole, the guests chosen, the foot in view', async ({
      page,
    }) => {
      await seat(page, size, 5);
      const chip = ticket(page).getByRole('button', { name: '3 personas' });
      await chip.click();
      await expect(chip).toHaveAttribute('aria-pressed', 'true');
      await shot(page, 'ticket-new');
      expect(await wholeLines(page)).toBeGreaterThanOrEqual(4);
      await expectFootWhole(page);
      const pay = await page.getByRole('button', { name: /^Cobrar/ }).boundingBox();
      expect(pay?.height ?? 0).toBeGreaterThanOrEqual(56);
    });

    test('only the selected line shows its buttons, as one row; a tap on another line moves them', async ({
      page,
    }) => {
      const names = await seat(page, size, 5);
      const lines = ticket(page).locator('.pos-tline');
      await expect(ticket(page).getByRole('button', { name: /^Cambiar/ })).toHaveCount(1);
      // The newest dish is the selected one until the waiter taps another.
      await expect(lines.nth(4).getByRole('button', { name: /^Cambiar/ })).toBeVisible();
      await lines.nth(1).locator('.pos-tline-main').click();
      await expect(lines.nth(1).getByRole('button', { name: /^Cambiar/ })).toBeVisible();
      await expect(ticket(page).getByRole('button', { name: /^Cambiar/ })).toHaveCount(1);
      await expect(lines.nth(1)).toContainText(names[1] ?? '');
      // The row of buttons is as tall as one 48 px target.
      const row = await lines.nth(1).locator('.pos-tline-controls').boundingBox();
      expect(row?.height ?? 0).toBeLessThanOrEqual(52);
    });

    test('the keyboard selects a line, and a sent line shows Descuento and Anular side by side', async ({
      page,
    }) => {
      await seat(page, size, 3);
      const lines = ticket(page).locator('.pos-tline');
      await lines.nth(0).locator('.pos-tline-main').focus();
      await page.keyboard.press('Enter');
      await expect(lines.nth(0).getByRole('button', { name: /^Cambiar/ })).toBeVisible();
      await expect(ticket(page).getByRole('button', { name: /^Cambiar/ })).toHaveCount(1);
      await ticket(page)
        .getByRole('button', { name: /^Enviar/ })
        .click();
      await expect(ticket(page).getByRole('alert')).toBeVisible();
      await lines.nth(1).locator('.pos-tline-main').click();
      const void1 = lines.nth(1).getByRole('button', { name: /^Anular/ });
      const disc1 = lines.nth(1).getByRole('button', { name: /^Descuento/ });
      await expect(void1).toBeVisible();
      await expect(ticket(page).getByRole('button', { name: /^Anular/ })).toHaveCount(1);
      const [a, b] = [await disc1.boundingBox(), await void1.boundingBox()];
      expect(Math.abs((a?.y ?? 0) - (b?.y ?? 99))).toBeLessThanOrEqual(1);
      expect(b?.height ?? 0).toBeGreaterThanOrEqual(48);
    });

    test('a sent order with the no-printer notice keeps at least four lines whole', async ({
      page,
    }) => {
      await seat(page, size, 5);
      await send(page);
      await shot(page, 'ticket-sent-notice');
      expect(await wholeLines(page)).toBeGreaterThanOrEqual(4);
      await expectFootWhole(page);
    });

    test('a split table keeps at least four lines whole, before and after a part is paid', async ({
      page,
    }) => {
      await seat(page, size, 5, 9250 * 3);
      await split(page, 3);
      await shot(page, 'ticket-split');
      expect(await wholeLines(page), 'split').toBeGreaterThanOrEqual(4);
      await expectFootWhole(page);
      await payPart(page);
      await shot(page, 'ticket-part-paid');
      expect(await wholeLines(page), 'part paid').toBeGreaterThanOrEqual(4);
      await expectFootWhole(page);
    });

    test('sent, split in 3 and one part paid (the fullest ticket): at least four lines whole', async ({
      page,
    }) => {
      await seat(page, size, 5, 9250 * 3);
      await send(page);
      await split(page, 3);
      await payPart(page);
      await shot(page, 'ticket-sent-split-paid');
      expect(await wholeLines(page)).toBeGreaterThanOrEqual(4);
      await expectFootWhole(page);
    });
  });
}

/** Enviar: the tablet has no printer, so the ticket says so, one notice per station. */
async function send(page: Page): Promise<void> {
  await ticket(page)
    .getByRole('button', { name: /^Enviar/ })
    .click();
  const alert = ticket(page).getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(alert.getByRole('listitem')).toHaveCount(2);
}

async function split(page: Page, parts: number): Promise<void> {
  await page.getByRole('button', { name: 'Dividir cuenta' }).click();
  await page
    .getByRole('dialog', { name: 'Dividir cuenta' })
    .getByRole('button', { name: `${String(parts)} partes` })
    .click();
  await expect(checks(page).getByRole('listitem')).toHaveCount(parts);
}

/** Pays the part Cobrar names, in cash, exactly. */
async function payPart(page: Page): Promise<void> {
  await openPay(page, page.locator('.pos-pay-button'));
  const sheet = page.getByRole('dialog', { name: 'Cobrar' });
  await sheet.getByRole('button', { name: /Exacto/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('region', { name: 'Cobros de la cuenta' })).toBeVisible();
}

/** True when the two boxes share any area. */
function overlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

for (const size of SIZES) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test(`a table split in 3 at ${tag}: every part and Imprimir whole, the part label clear of Cobrar (#1190)`, async ({
    page,
  }) => {
    await seat(page, size, 1, 9250 * 3);
    await page.getByRole('button', { name: 'Dividir cuenta' }).click();
    const sheet = page.getByRole('dialog', { name: 'Dividir cuenta' });
    await sheet.getByRole('button', { name: '3 partes' }).click();
    await expect(checks(page).getByRole('listitem')).toHaveCount(3);
    await shot(page, 'split-3');

    // Every part and its button lie whole inside the bar (the bar itself inside the window).
    const bar = checks(page);
    const barBox = await bar.boundingBox();
    expect(barBox).not.toBeNull();
    expect((barBox?.x ?? 0) + (barBox?.width ?? 0)).toBeLessThanOrEqual(size.width);
    const list = await bar.getByRole('list').boundingBox();
    for (let i = 0; i < 3; i += 1) {
      const item = checks(page).getByRole('listitem').nth(i);
      const item_ = await item.boundingBox();
      const print = await item.getByRole('button', { name: 'Imprimir' }).boundingBox();
      for (const [what, box] of [
        ['part', item_],
        ['Imprimir', print],
      ] as const) {
        expect(box, `${what} ${String(i + 1)}`).not.toBeNull();
        expect(box?.x ?? 0, `${what} ${String(i + 1)}: left`).toBeGreaterThanOrEqual(
          (list?.x ?? 0) - 1,
        );
        expect(
          (box?.x ?? 0) + (box?.width ?? 0),
          `${what} ${String(i + 1)}: right`,
        ).toBeLessThanOrEqual((list?.x ?? 0) + (list?.width ?? 0) + 1);
      }
    }
    // The bar does not scroll sideways: nothing is hidden behind its edge.
    expect(
      await bar.getByRole('list').evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);

    // Cobrar says the part under its amount: the part's label and the word do not overlap.
    const pay = page.locator('.pos-pay-button');
    await expect(pay).toContainText('Parte 1 de 3');
    const parts = await pay.evaluate((button) => {
      const part = button.querySelector('.pos-pay-part')?.getBoundingClientRect();
      const word = document.createRange();
      const text = [...button.childNodes].find(
        (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').includes('Cobrar'),
      );
      if (part === undefined || text === undefined) return null;
      word.selectNodeContents(text);
      const w = word.getBoundingClientRect();
      const amount = button.querySelector('span')?.getBoundingClientRect();
      const box = (r: DOMRect | undefined) =>
        r === undefined ? null : { x: r.x, y: r.y, width: r.width, height: r.height };
      return { part: box(part), word: box(w), amount: box(amount) };
    });
    expect(parts?.part).not.toBeNull();
    expect(parts?.word).not.toBeNull();
    if (parts?.part != null && parts.word != null) {
      expect(overlap(parts.part, parts.word), 'the part label covers the word Cobrar').toBe(false);
    }
    if (parts?.part != null && parts.amount != null) {
      expect(overlap(parts.part, parts.amount), 'the part label covers the amount').toBe(false);
    }
    const box = await pay.boundingBox();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(size.height);

    // The label sits inside the button with air above and below, as large as the foot's small
    // print and in the button's own colour (white on green, not the foot's muted grey).
    const label = await pay.evaluate((button) => {
      const el = button.querySelector('.pos-pay-part');
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      const b = button.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        above: r.top - b.top,
        below: b.bottom - r.bottom,
        size: Number.parseFloat(style.fontSize),
        sameColour: style.color === getComputedStyle(button).color,
      };
    });
    expect(label).not.toBeNull();
    expect(label?.below ?? 0, 'air under the label').toBeGreaterThanOrEqual(5);
    expect(label?.above ?? 0, 'air over the label').toBeGreaterThanOrEqual(5);
    expect(label?.size ?? 0, 'label size').toBeGreaterThanOrEqual(13);
    expect(label?.sameColour, 'label has the colour of the button text').toBe(true);
  });
}

test('a short landscape window keeps the ticket 440 px tall (the panel scrolls instead)', async ({
  page,
}) => {
  await seat(page, { width: 1180, height: 600 }, 5);
  const box = await ticket(page).boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(439);
  // The panel scrolls to the foot: Cobrar is reachable.
  const pay = page.getByRole('button', { name: /^Cobrar/ });
  await pay.scrollIntoViewIfNeeded();
  await expect(pay).toBeInViewport({ ratio: 1 });
});

test('a portrait tablet keeps the ticket as a panel under the menu (#1191)', async ({ page }) => {
  await seat(page, { width: 800, height: 1280 }, 5);
  const [menuBox, ticketBox] = [await menu(page).boundingBox(), await ticket(page).boundingBox()];
  expect(ticketBox?.y ?? 0).toBeGreaterThanOrEqual((menuBox?.y ?? 0) + (menuBox?.height ?? 0) - 1);
});

test('the phone keeps every line plain: no selecting, and its split button is the strip one (#1191)', async ({
  page,
}) => {
  await seat(page, { width: 390, height: 844 }, 3);
  const info = await page.evaluate(() => ({
    lines: document.querySelectorAll('.pos-tline-main').length,
    roles: document.querySelectorAll('.pos-tline-main[role]').length,
    visibleSplit: [...document.querySelectorAll('button')].filter(
      (b) => b.textContent === 'Dividir cuenta' && b.getClientRects().length > 0,
    ).length,
  }));
  expect(info.lines).toBe(3);
  expect(info.roles).toBe(0);
  expect(info.visibleSplit).toBeLessThanOrEqual(1);
});
