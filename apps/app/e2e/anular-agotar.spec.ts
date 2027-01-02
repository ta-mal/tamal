import { type BrowserContext, expect, type Page, test } from './base';
import { enter, giveOwnTable, pairByLink, typePin } from './helpers';
import { floorAsAna, makeDishes, menu, OWNER, openOwnTable, ticket, unique } from './r6-helpers';
import { voidedRows } from './ticket-helpers';

/**
 * TM-2330 (proposed, recommended default, waiter loop r170): a sent dish voided with the reason
 * "Se acabó" offers "Y marcar agotado", on by default. The ONE manager's PIN typed for the void
 * also signs the sold-out mark (two proofs from one typing), so the dish goes agotado on every
 * tablet at the next pull with no second job on the menu card. Ana (waiter) voids with Marisol's
 * PIN: 3 taps and the PIN, as a void was. The dish and the table are this test's own; the dish is
 * put back for sale afterwards.
 */

const marked: string[] = [];
const opened: BrowserContext[] = [];

async function isAvailable(page: Page, id: string): Promise<boolean> {
  const answer = await page.request.get(`/v1/menu/items/${id}`, { headers: OWNER });
  return ((await answer.json()) as { is_available: boolean }).is_available;
}

async function cocina(page: Page): Promise<string> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  if (kitchen === undefined) throw new Error('The demo has no Cocina station.');
  return kitchen.id;
}

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { tamalPrinter: unknown };
    w.tamalPrinter = { print: () => Promise.resolve({ ok: true }) };
  });
}

const tile = (page: Page, name: string) =>
  menu(page).locator('.pos-tile', { has: page.locator('.pos-item', { hasText: name }) });

test.describe('a void with "Se acabó" also marks the dish agotado (TM-2330)', () => {
  test.setTimeout(180_000);
  test.afterEach(async ({ request }) => {
    for (const context of opened.splice(0)) await context.close().catch(() => undefined);
    for (const id of marked.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_available: true } })
        .catch(() => undefined);
    }
  });

  test('Ana voids a sent dish with "Se acabó" and Marisol\'s PIN; a second tablet shows it agotado', async ({
    page,
    browser,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const dish = unique('Gringa');
    const [dishId = ''] = await makeDishes(page, [dish], { station_id: await cocina(page) });
    marked.push(dishId);
    await plugPrinter(page);

    const label = await floorAsAna(page);
    await openOwnTable(page, label);
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tile(page, dish).getByRole('button', { name: dish }).click();
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await expect(page.getByRole('region', { name: 'Mesas', exact: true })).toBeVisible();
    await openOwnTable(page, label);

    // Anular, "Se acabó": the chip comes on by itself; "No, no se preparó"; the PIN does both.
    await ticket(page)
      .getByRole('button', { name: `Anular ${dish}` })
      .click();
    const sheet = page.getByRole('dialog', { name: `Anular ${dish}` });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('void-mark-out')).toHaveCount(0);
    await sheet.getByRole('radio', { name: 'Se acabó' }).click();
    const chip = sheet.getByRole('button', { name: 'Y marcar agotado' });
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await sheet.getByRole('radio', { name: 'No, no se preparó' }).click();
    await expect(sheet).toContainText(
      'Pide a un gerente que escriba su PIN para anular y marcar agotado.',
    );
    await expect(sheet.locator('.pin-key').first()).toBeEnabled();
    await typePin(page, '1111');
    await expect(sheet).toHaveCount(0);
    await expect(page.getByText(`${dish} anulado y agotado.`)).toBeVisible();
    await expect(await voidedRows(page)).toContainText('Autorizó Marisol');
    // This tablet at once; the server once the mark went (before any sale: marks go first).
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await expect(tile(page, dish).locator('.pos-pill.is-out')).toBeVisible();
    await expect.poll(() => isAvailable(page, dishId), { timeout: 30_000 }).toBe(false);

    // A second tablet, at its next pull: the dish is agotado there too, nobody can ring it.
    const context = await browser.newContext({
      ...(baseURL === undefined ? {} : { baseURL }),
      locale: 'es-MX',
      viewport: { width: 1024, height: 768 },
    });
    opened.push(context);
    const other = await context.newPage();
    // Its own table (a table is this tablet's alone); nothing is rung there.
    const otherLabel = await giveOwnTable(other);
    await pairByLink(other);
    await enter(other, 'Ana', '3333');
    await openOwnTable(other, otherLabel);
    await menu(other).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await expect(tile(other, dish).locator('.pos-pill.is-out')).toBeVisible({ timeout: 30_000 });
  });
});
