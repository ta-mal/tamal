import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, giveOwnTable, leaveOrder, pairByLink, tapDish, typePin } from './helpers';
import {
  floorAsAna,
  makeDishes,
  menu,
  OWNER,
  openOwnTable,
  shot,
  ticket,
  unique,
} from './r6-helpers';
import { navigation } from './shell-helpers';
import { addDish, voidedRows } from './ticket-helpers';

/**
 * #1903 (proposed, recommended default "avisar-meseros", waiter loop r68): the cook marks a dish
 * agotado on Cocina after a table already sent it. With no tap, the waiter's tablet shows it:
 * Cocina reads "AGOTADO" with "Avisar al mesero" on the ticket, the table's tile on Mesas says
 * "Agotado: <dish>", and the order line "Agotado: ofrece otra cosa". "Cambiar" then the new dish
 * (2 taps) opens the old dish's void with "Se acabó" chosen; a waiter's void of a sent dish still
 * takes a manager's PIN (the rules do not change). Once the void stands the replacement goes on,
 * keeping the note; closing the sheet adds nothing. Every dish here is this test's own; the one
 * marked agotado is put back.
 *
 * The brief said "Beto marks it": Beto is the demo's cashier, who has no `pos.sold_out`; the cook
 * (Chuy, round 68's cook) marks it from Cocina, as the waiter loop did.
 */

const marked: string[] = [];
const opened: BrowserContext[] = [];

async function isAvailable(page: Page, id: string): Promise<boolean> {
  const answer = await page.request.get(`/v1/menu/items/${id}`, { headers: OWNER });
  return ((await answer.json()) as { is_available: boolean }).is_available;
}

/** The demo's kitchen station, so a send has somewhere to go. */
async function cocina(page: Page): Promise<string> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  if (kitchen === undefined) throw new Error('The demo has no Cocina station.');
  return kitchen.id;
}

/** A driver that takes every ticket, as the native shell does. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { tamalPrinter: unknown };
    w.tamalPrinter = { print: () => Promise.resolve({ ok: true }) };
  });
}

/** The cook's own tablet, on Cocina. */
async function kitchenTablet(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1024, height: 768 },
  });
  opened.push(context);
  const page = await context.newPage();
  await pairByLink(page);
  await enter(page, 'Chuy', '4444');
  await expect(page.getByTestId('cocina')).toBeVisible();
  return page;
}

const line = (page: Page, name: string) => ticket(page).locator('.pos-tline', { hasText: name });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) });

test.describe('a dish that runs out after the table sent it (#1903)', () => {
  test.setTimeout(180_000);
  test.afterEach(async ({ request }) => {
    for (const context of opened.splice(0)) await context.close().catch(() => undefined);
    for (const id of marked.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_available: true } })
        .catch(() => undefined);
    }
  });

  test('the cook marks Pozole agotado; the waiter sees it on Mesas and swaps it in 2 taps', async ({
    page,
    browser,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const pozole = unique('Pozole');
    const tinga = unique('Tinga');
    const station = await cocina(page);
    const [pozoleId = ''] = await makeDishes(page, [pozole, tinga], { station_id: station });
    await plugPrinter(page);
    // #2049: the dish runs out well after the send here, so its void is the manager's PIN path,
    // not the quick void of a dish sent under 90 s ago: the tablet's clock moves on below.
    await page.clock.install();

    // Don Chuy's table sends a Pozole "Sin cebolla".
    const label = await floorAsAna(page);
    await openOwnTable(page, label);
    await addDish(page, pozole, true);
    await expect(line(page, pozole)).toContainText('Sin cebolla');
    // Enviar sends it and goes back to Mesas, as every send does.
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await expect(page.getByRole('region', { name: 'Mesas', exact: true })).toBeVisible();
    await expect(tile(page, label)).toBeVisible();
    await expect(tile(page, label).getByTestId('tile-sold-out')).toHaveCount(0);

    // The cook runs out: "Agotar", the dish, then the one button (#1877: the sheet stays open
    // to tick more dishes; no PIN).
    const cook = await kitchenTablet(browser, baseURL);
    marked.push(pozoleId);
    await cook.getByTestId('cocina-agotar-chip').click();
    await cook
      .getByTestId('cocina-agotar-sheet')
      .getByRole('button', { name: `Agotar ${pozole}` })
      .click();
    await cook.getByTestId('cocina-agotar-confirm').click();
    await expect(cook.getByTestId('cocina-sold-out-done')).toContainText(
      `${pozole} quedó agotado.`,
    );
    await expect.poll(() => isAvailable(cook, pozoleId), { timeout: 30_000 }).toBe(false);

    // Mesas, at the waiter's next pull, with no tap: the tile says which table.
    const mark = tile(page, label).getByTestId('tile-sold-out');
    await expect(mark).toHaveText(`Agotado: ${pozole}`, { timeout: 30_000 });
    await shot(page, '1903-mesas');

    // This tablet's Cocina reads the ticket's dish AGOTADO, with "Avisar al mesero".
    await navigation(page).getByRole('button', { name: 'Cocina', exact: true }).click();
    const ticketOf = page.getByTestId('cocina-ticket').filter({ hasText: pozole });
    await expect(ticketOf.getByTestId('cocina-sold-out')).toHaveText('AGOTADO');
    await ticketOf.getByTestId('cocina-tell').click();
    await expect(ticketOf.getByTestId('cocina-told')).toContainText(
      `Ana ya ve “Agotado: ${pozole}”`,
    );
    await shot(page, '1903-cocina');
    await navigation(page).getByRole('button', { name: 'Mesas', exact: true }).click();
    await expect(mark).toBeVisible();

    // One tap to the table: the line says it, with Cambiar and Quitar.
    await tile(page, label).click();
    await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
    const out = line(page, pozole).getByTestId('sold-out-sent');
    await expect(out).toContainText('Agotado: ofrece otra cosa');
    await expect(out.getByTestId('drop-sent')).toBeVisible();
    await shot(page, '1903-order');
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(tinga);
    const face = menu(page).getByRole('button', { name: tinga });
    await expect(face).toBeVisible();
    await page.clock.fastForward(91_000);

    // Cambiar, then the dish: 2 taps open the Pozole's void. The Tinga waits for the void, so
    // closing the sheet leaves the bill as it was: never both dishes on it.
    const sheet = page.getByRole('dialog', { name: `Anular ${pozole}` });
    await out.getByTestId('swap-sent').click();
    await expect(page.getByTestId('swap-pick')).toContainText(pozole);
    await tapDish(face);
    await expect(sheet).toBeVisible();
    await expect(line(page, tinga)).toHaveCount(0);
    await sheet.getByRole('button', { name: 'Cerrar' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(line(page, tinga)).toHaveCount(0);
    await expect(out).toBeVisible();

    // Cambiar, then Quitar instead: the swap ends; the void sheet is Quitar's alone.
    await out.getByTestId('swap-sent').click();
    await expect(page.getByTestId('swap-pick')).toBeVisible();
    await out.getByTestId('drop-sent').click();
    await expect(sheet).toBeVisible();
    await expect(page.getByTestId('swap-pick')).toHaveCount(0);
    await sheet.getByRole('button', { name: 'Cerrar' }).click();
    await expect(sheet).toHaveCount(0);

    // Again, for real: Cambiar, then the dish (2 taps).
    let taps = 0;
    await out.getByTestId('swap-sent').click();
    taps += 1;
    await expect(page.getByTestId('swap-pick')).toContainText(pozole);
    await tapDish(face);
    taps += 1;
    expect(taps).toBe(2);

    // The Pozole's void opens with "Se acabó" and "No, no se preparó" chosen: a manager's PIN.
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('radio', { name: 'Se acabó' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(sheet.getByRole('radio', { name: 'No, no se preparó' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await typePin(page, '1111');
    await expect(sheet).toHaveCount(0);
    await expect(await voidedRows(page)).toContainText(pozole);
    // Once the void stands the Tinga is on, with the Pozole's note.
    await expect(line(page, tinga)).toContainText('Sin cebolla');
    await expect(ticket(page).getByTestId('sold-out-sent')).toHaveCount(0);
    await expect(ticket(page).getByRole('button', { name: 'Enviar (1)' })).toBeEnabled();
    await leaveOrder(page);
    await expect(tile(page, label).getByTestId('tile-sold-out')).toHaveCount(0);
  });

  test('a dish that runs out seconds after Ana sent it: Cambiar, the dish and one confirm, no PIN (#2049)', async ({
    page,
    browser,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const pozole = unique('Pozole');
    const tinga = unique('Tinga');
    const station = await cocina(page);
    const [pozoleId = ''] = await makeDishes(page, [pozole, tinga], { station_id: station });
    await plugPrinter(page);
    // The cook's tablet is up before the send, so Cambiar comes well inside the 90 s: the mark
    // and one pull (every 5 s) are all that stand between them.
    const cook = await kitchenTablet(browser, baseURL);

    // Ana's tablet pushes (no `keepSalesOnTablet`): the server takes a quick void only after it
    // stored the send, so an unpushed send keeps the PIN path.
    const label = await giveOwnTable(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
    await openOwnTable(page, label);
    await addDish(page, pozole, true);
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await expect(page.getByRole('region', { name: 'Mesas', exact: true })).toBeVisible();

    marked.push(pozoleId);
    await cook.getByTestId('cocina-agotar-chip').click();
    await cook
      .getByTestId('cocina-agotar-sheet')
      .getByRole('button', { name: `Agotar ${pozole}` })
      .click();
    await cook.getByTestId('cocina-agotar-confirm').click();
    await expect.poll(() => isAvailable(cook, pozoleId), { timeout: 30_000 }).toBe(false);
    await expect(tile(page, label).getByTestId('tile-sold-out')).toHaveText(`Agotado: ${pozole}`, {
      timeout: 30_000,
    });

    await tile(page, label).click();
    const out = line(page, pozole).getByTestId('sold-out-sent');
    await expect(out).toContainText('Agotado: ofrece otra cosa');
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(tinga);
    const face = menu(page).getByRole('button', { name: tinga });
    await expect(face).toBeVisible();

    // Cambiar, the dish: the sheet says no PIN is needed, "Se acabó" chosen, one confirm.
    await out.getByTestId('swap-sent').click();
    await tapDish(face);
    const sheet = page.getByRole('dialog', { name: `Anular ${pozole}` });
    await expect(sheet).toContainText('No hace falta PIN');
    await expect(sheet.getByRole('radio', { name: 'Se acabó' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(sheet.getByRole('radio', { name: 'No, no se preparó' })).toHaveCount(0);
    await expect(sheet.locator('.pos-void-pad')).toHaveCount(0);
    await sheet.getByTestId('void-confirm').click();
    await expect(sheet).toHaveCount(0);

    const voided = await voidedRows(page);
    await expect(voided.filter({ hasText: pozole })).toContainText('sin PIN (menos de 90 s)');
    await expect(line(page, tinga)).toContainText('Sin cebolla');
    await expect(ticket(page).getByTestId('sold-out-sent')).toHaveCount(0);
    await expect(ticket(page).getByRole('button', { name: 'Enviar (1)' })).toBeEnabled();
    await leaveOrder(page);
    await expect(tile(page, label).getByTestId('tile-sold-out')).toHaveCount(0);
  });
});
