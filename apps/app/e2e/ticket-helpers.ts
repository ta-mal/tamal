import { expect, type Locator, type Page } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, openPay, pairByLink, tapDish } from './helpers';

/**
 * What ticket-lines.spec.ts and ticket-lines-real.spec.ts share (#1191): a table of its own with
 * dishes on it, the count of order lines that lie whole in the ticket, and the sent, split and
 * paid states. The mock is shared and never reset: every dish has a name no other run uses.
 * `TAMAL_SHOTS=<folder>` also takes pictures (`TAMAL_SHOT_TAG` names them: before, after).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const OUT = process.env.TAMAL_SHOTS;
const TAG = process.env.TAMAL_SHOT_TAG ?? 'after';

export const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
export const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
export const checks = (page: Page) => page.getByRole('region', { name: 'Cuentas' });

/**
 * The voided lines of the order (#1430: they wait behind one "1 anulado" line): waits for that
 * line, opens it when it is closed and gives the lines. Use `toHaveCount(0)` on
 * `getByTestId('voided-toggle')` for "nothing voided".
 */
export async function voidedRows(page: Page): Promise<Locator> {
  const toggle = ticket(page).getByTestId('voided-toggle');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  const rows = ticket(page).locator('.is-voided');
  await expect(rows.first()).toBeVisible();
  return rows;
}

export async function shot(page: Page, name: string): Promise<void> {
  if (OUT === undefined) return;
  const size = page.viewportSize();
  await page.screenshot({
    path: `${OUT}/${TAG}-${String(size?.width)}x${String(size?.height)}-${name}.png`,
  });
}

/**
 * Real dishes have long names and a note under them (a waiter's "Sin cebolla"), so a line is two
 * or three rows tall; the plain `Plato1` of the first specs is one row (why #1191 came back
 * three times with the guard green).
 */
export interface SeatOptions {
  price?: number;
  real?: boolean;
}

/**
 * A table of its own with `count` dishes of `price` centavos on its order (the first two on
 * different stations, so a tablet with no printer has two notices to give after Enviar).
 */
export async function seat(
  page: Page,
  size: { width: number; height: number },
  count: number,
  options: SeatOptions = {},
): Promise<string[]> {
  const price = options.price ?? 3500;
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
    const name =
      options.real === true
        ? `Torta de pastor ${stamp}${String(i + 1)}`
        : `Plato${String(i + 1)}${stamp}`;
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
    await addDish(page, name, options.real === true);
  }
  await expect(ticket(page).locator('.pos-tline')).toHaveCount(count);
  return names;
}

/** One dish on the order; a real one with the ready-made note "Sin cebolla" under it. */
export async function addDish(page: Page, name: string, withNote: boolean): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  if (withNote) {
    const tile = page.locator('.pos-tile', { has: page.locator('.pos-item', { hasText: name }) });
    const sheet = page.getByRole('dialog', { name });
    // The menu re-ranks as the search settles: a tap that landed on the old tile is repeated.
    await expect(async () => {
      await tile.getByRole('button', { name: 'Nota' }).click();
      await expect(sheet).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 20_000 });
    await sheet.getByRole('button', { name: 'Sin cebolla' }).click();
    return;
  }
  await tapDish(menu(page).getByRole('button', { name }));
}

/** How many lines lie whole inside the lines' box, with the box scrolled to its top. */
export async function wholeLines(page: Page): Promise<number> {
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
export async function expectFootWhole(page: Page): Promise<void> {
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

/**
 * Enviar: the tablet has no printer, so the ticket says so, one notice per station. The ticket's
 * foot goes through two layouts while the send lands (the notice first appears beside the old
 * Enviar button, taller than it ends up), so the helper returns only when the foot has settled:
 * the notice is in and "Todo enviado" has replaced Enviar. A measure taken any earlier caught
 * the lines' box 36 px short (flaky 0.34 share and 3 whole lines in ticket-lines-real).
 */
export async function send(page: Page): Promise<void> {
  await ticket(page)
    .getByRole('button', { name: /^Enviar/ })
    .click();
  const alert = ticket(page).getByRole('alert');
  await expect(alert).toBeVisible();
  // A tablet gives both stations one row (TM-1968), a phone one row each: both are named.
  await expect(alert.getByRole('listitem')).toHaveCount(
    (page.viewportSize()?.width ?? 0) > 720 ? 1 : 2,
  );
  await expect(alert).toContainText('Cocina');
  await expect(alert).toContainText('Barra');
  await expect(ticket(page).locator('.pos-all-sent')).toBeVisible();
  await expect(ticket(page).getByRole('button', { name: /^Enviar/ })).toHaveCount(0);
}

export async function split(page: Page, parts: number): Promise<void> {
  await page.getByRole('button', { name: 'Dividir cuenta' }).click();
  await page
    .getByRole('dialog', { name: 'Dividir cuenta' })
    .getByRole('button', { name: `${String(parts)} partes` })
    .click();
  await expect(checks(page).getByRole('listitem')).toHaveCount(parts);
}

/** Pays the part Cobrar names, in cash, exactly. */
export async function payPart(page: Page): Promise<void> {
  await openPay(page, page.locator('.pos-pay-button'));
  const sheet = page.getByRole('dialog', { name: 'Cobrar' });
  await sheet.getByRole('button', { name: /Exacto/ }).click();
  await expect(sheet).toBeHidden();
  // On a phone with a split's parts over the menu the payments are at the top of the order sheet
  // (round 8, #1320), seen once the sheet is open; on a tablet they are on the screen.
  const payments = page.locator('[aria-label="Cobros de la cuenta"]');
  await expect(payments).toBeAttached();
  if ((page.viewportSize()?.width ?? 0) > 720) await expect(payments).toBeVisible();
}
