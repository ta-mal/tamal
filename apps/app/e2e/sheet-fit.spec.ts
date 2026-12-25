import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './base';
import {
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  openOrder,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';

/**
 * #1192 and #1193: the pay sheet and the manager's PIN pad (void) fit the screen: no sideways
 * overflow on a phone, the cash buttons and the PIN pad in view with no scrolling, and the
 * primary action at the bottom. `TAMAL_SHOTS=<folder>` also takes pictures (`TAMAL_SHOT_TAG`
 * names them: before, after). The mock is shared and never reset: own dishes, own tables.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const OUT = process.env.TAMAL_SHOTS;
const TAG = process.env.TAMAL_SHOT_TAG ?? 'after';
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const SIZES = [
  { width: 390, height: 844 },
  { width: 390, height: 667 },
  { width: 360, height: 640 },
  { width: 800, height: 1280 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
];

const table = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

async function shot(page: Page, name: string): Promise<void> {
  if (OUT === undefined) return;
  const size = page.viewportSize();
  await page.screenshot({
    path: `${OUT}/${TAG}-${String(size?.width)}x${String(size?.height)}-${name}.png`,
  });
}

/** A table of its own with one dish of `price` centavos; `send` sends it to the kitchen. */
async function seat(
  page: Page,
  who: { name: string; pin: string },
  size: { width: number; height: number },
  send: boolean,
  price = 21000,
): Promise<string> {
  await page.setViewportSize(size);
  const label = await giveOwnTable(page);
  const name = unique('Costilla');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const kitchen = ((await stations.json()) as { items: { id: string; name: string }[] }).items.find(
    (s) => s.name === 'Cocina',
  );
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price, station_id: kitchen?.id },
  });
  expect(made.ok()).toBe(true);
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  await table(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  if (send) {
    await ticket(page)
      .getByRole('button', { name: /^Enviar/ })
      .click();
    await expect(table(page, label)).toContainText('$');
    await table(page, label).click();
  }
  return name;
}

async function settled(page: Page): Promise<void> {
  // The sheet slides up for 220 ms: measure it where it stops.
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))),
  );
}

interface Report {
  /** Visible controls with an edge outside the screen. */
  outside: string[];
  /** Containers (the dialog and its parts) scrolling sideways. */
  sideways: string[];
  /** The sheet body scrolls up and down. */
  scrolls: boolean;
  /** Controls below the sheet body's visible bottom edge. */
  hidden: string[];
  small: string[];
}

/** What is cut off in the open dialog, without scrolling anything. */
async function measure(dialog: Locator): Promise<Report> {
  return dialog.evaluate((root) => {
    const view = { w: window.innerWidth, h: window.innerHeight };
    const body = root.querySelector('.pos-sheet-body');
    const box = body?.getBoundingClientRect();
    const out: Report = { outside: [], sideways: [], scrolls: false, hidden: [], small: [] };
    const label = (el: Element) =>
      `${el.tagName.toLowerCase()}.${el.getAttribute('class') ?? ''}:${el.textContent.trim().slice(0, 20)}`;
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (el.scrollWidth > el.clientWidth + 1) {
        const overflow = getComputedStyle(el).overflowX;
        if (
          overflow !== 'visible' &&
          el.clientWidth > 0 &&
          !el.matches('input') &&
          getComputedStyle(el).clipPath === 'none'
        ) {
          out.sideways.push(label(el));
        }
      }
    }
    for (const el of root.querySelectorAll('button, input, label, h2, em, p, small')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (getComputedStyle(el).clipPath !== 'none') continue;
      // A word wider than its button spills out of it even when nothing is cut.
      if (el.matches('button, label') && el.scrollWidth > el.clientWidth + 1) {
        out.sideways.push(`spill ${label(el)}`);
      }
      if (r.left < -0.5 || r.right > view.w + 0.5) out.outside.push(label(el));
      const inBody = body?.contains(el) === true;
      if (inBody && box !== undefined && r.bottom > box.bottom + 1) out.hidden.push(label(el));
      // A method's radio is invisible and covers its whole label, which is the target measured.
      if (el.matches('button, input:not([type=radio])') && r.height < 47.5) {
        out.small.push(`${label(el)} ${String(Math.round(r.height))}`);
      }
    }
    out.scrolls = body !== null && body.scrollHeight > body.clientHeight + 1;
    return out;
  });
}

for (const size of SIZES) {
  const tag = `${String(size.width)}x${String(size.height)}`;

  test.describe(`pay sheet at ${tag} (#1192)`, () => {
    test('cash: whole, nothing sideways, bills and Cobrar in view with no scrolling', async ({
      page,
    }) => {
      await seat(page, { name: 'Beto', pin: '2222' }, size, true);
      await page.getByRole('button', { name: /^Cobrar/ }).click();
      await expect(pay(page)).toBeVisible();
      await settled(page);
      await shot(page, '20-pay-cash');
      const report = await measure(pay(page));
      expect(report.outside).toEqual([]);
      expect(report.sideways).toEqual([]);
      expect(report.scrolls).toBe(false);
      expect(report.hidden).toEqual([]);
      expect(report.small).toEqual([]);
      const view = page.viewportSize();
      const submit = await pay(page).locator('.pos-submit').boundingBox();
      expect(submit?.height ?? 0).toBeGreaterThanOrEqual(56);
      expect((submit?.y ?? 0) + (submit?.height ?? 0)).toBeLessThanOrEqual(view?.height ?? 0);
      for (const name of ['Exacto']) {
        await expect(pay(page).getByRole('button', { name, exact: true })).toBeInViewport({
          ratio: 1,
        });
      }
    });

    test('a bill closes the check and "Listo" is whole and in view', async ({ page }) => {
      await seat(page, { name: 'Beto', pin: '2222' }, size, true);
      await page.getByRole('button', { name: /^Cobrar/ }).click();
      await pay(page).locator('.pos-quick-cash .pos-chip').nth(1).click();
      await expect(page.getByTestId('change-due')).toBeVisible();
      await settled(page);
      await shot(page, '21-pay-done');
      const report = await measure(pay(page).or(page.getByRole('dialog')));
      expect(report.outside).toEqual([]);
      expect(report.sideways).toEqual([]);
      await expect(page.getByRole('button', { name: 'Listo' })).toBeInViewport({ ratio: 1 });
    });

    test('split in three, with a card: whole, nothing sideways, Cobrar in view', async ({
      page,
    }) => {
      await seat(page, { name: 'Beto', pin: '2222' }, size, true, 3500);
      // On a phone "Dividir cuenta" is in the order's sheet (design section 7).
      await openOrder(page);
      await page.getByRole('button', { name: 'Dividir cuenta' }).click();
      await page
        .getByRole('dialog', { name: 'Dividir cuenta' })
        .getByRole('button', { name: '3 partes' })
        .click();
      await expect(page.getByRole('region', { name: 'Cuentas' }).getByRole('listitem')).toHaveCount(
        3,
      );
      await page.getByRole('button', { name: /^Cobrar/ }).click();
      await expect(pay(page)).toBeVisible();
      await settled(page);
      await shot(page, '22-pay-split');
      const cash = await measure(pay(page));
      expect(cash.outside).toEqual([]);
      expect(cash.sideways).toEqual([]);
      expect(cash.hidden).toEqual([]);
      expect(cash.small).toEqual([]);
      await expect(pay(page).getByRole('button', { name: 'Exacto', exact: true })).toBeInViewport({
        ratio: 1,
      });
      // The tip's own field opens a row of its own.
      await pay(page).getByRole('button', { name: 'Otra', exact: true }).click();
      const tipped = await measure(pay(page));
      expect(tipped.outside).toEqual([]);
      expect(tipped.sideways).toEqual([]);
      await pay(page).getByRole('radio', { name: 'Tarjeta' }).check({ force: true });
      await shot(page, '23-pay-split-card');
      const card = await measure(pay(page));
      expect(card.outside).toEqual([]);
      expect(card.sideways).toEqual([]);
      expect(card.small).toEqual([]);
      await expect(pay(page).locator('.pos-submit')).toBeInViewport({ ratio: 1 });
    });

    test('the unsent question is whole and its buttons are in view', async ({ page }) => {
      await seat(page, { name: 'Beto', pin: '2222' }, size, false);
      await page.getByRole('button', { name: /^Cobrar/ }).click();
      const question = page.getByRole('dialog', { name: 'Hay 1 platillo sin enviar' });
      await expect(question).toBeVisible();
      await settled(page);
      await shot(page, '24-pay-unsent');
      const report = await measure(question);
      expect(report.outside).toEqual([]);
      expect(report.sideways).toEqual([]);
      await expect(question.getByRole('button', { name: 'Cobrar sin enviar' })).toBeInViewport({
        ratio: 1,
      });
      await expect(question.getByRole('button', { name: 'Enviar y cobrar' })).toBeInViewport({
        ratio: 1,
      });
    });
  });
}

// D22: a phone taller than 860 px is not "short", so only the 440 px rule stacks the amount's
// name above its field. Deleting that rule must fail here.
for (const size of [
  { width: 390, height: 932 },
  { width: 430, height: 932 },
]) {
  test(`pay sheet at ${String(size.width)}x${String(size.height)}: the amount takes a whole row (D22)`, async ({
    page,
  }) => {
    await seat(page, { name: 'Beto', pin: '2222' }, size, true);
    await page.getByRole('button', { name: /^Cobrar/ }).click();
    await expect(pay(page)).toBeVisible();
    await settled(page);
    const label = await pay(page).locator('.pos-pay-amount > label').boundingBox();
    const field = await pay(page).locator('.pos-pay-amount .pos-money-row').boundingBox();
    expect(label).not.toBeNull();
    expect(field).not.toBeNull();
    // Stacked: the field starts under the name, not beside it, and spans the row.
    expect(field?.y ?? 0).toBeGreaterThanOrEqual((label?.y ?? 0) + (label?.height ?? 0) - 1);
    expect(field?.width ?? 0).toBeGreaterThanOrEqual((label?.width ?? 0) - 1);
  });
}

for (const size of SIZES) {
  const tag = `${String(size.width)}x${String(size.height)}`;
  test(`void: the manager's PIN pad is whole and in view at ${tag} (#1193)`, async ({ page }) => {
    const name = await seat(page, { name: 'Ana', pin: '3333' }, size, true, 4000);
    await openOrder(page);
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    const sheet = page.getByRole('dialog', { name: /^Anular / });
    await expect(sheet).toBeVisible();
    await settled(page);
    await sheet.getByRole('radio', { name: 'Se acabó' }).click();
    await sheet.getByRole('radio', { name: 'No, no se preparó' }).click();
    await settled(page);
    await shot(page, '30-void');
    const report = await measure(sheet);
    expect(report.outside).toEqual([]);
    expect(report.sideways).toEqual([]);
    // A tablet shows every question and the pad at once; a phone has one column with the pad last.
    if (size.width < 720) {
      // The pad never lies over the last question (the note: no manager is picked, #1216).
      const chip = sheet.getByLabel('Nota (opcional)');
      await chip.scrollIntoViewIfNeeded();
      const chipBox = await chip.boundingBox();
      const padBox = await sheet.locator('.pos-void-pad').boundingBox();
      expect((chipBox?.y ?? 0) + (chipBox?.height ?? 0)).toBeLessThanOrEqual((padBox?.y ?? 0) + 1);
    }
    if (size.width >= 720) {
      expect(report.scrolls).toBe(false);
      expect(report.hidden).toEqual([]);
    }
    for (const digit of ['1', '5', '0']) {
      await expect(sheet.locator('.pin-key', { hasText: new RegExp(`^${digit}$`) })).toBeInViewport(
        {
          ratio: 1,
        },
      );
    }
    // The pad still works: the void goes through with the manager's PIN.
    await typePin(page, '1111');
    await expect(sheet).toHaveCount(0);
  });
}
