import type { Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * #1714 (proposed, recommended default "en-espera", waiter loop r29): a main course held back
 * stays "En espera" with the order. Leaving the table does not ask about it, the floor tile says
 * "1 en espera" (not "sin enviar"), reopening the table (and a restart) shows it held with its
 * chip and "Enviar en espera (1)", and firing it later takes 2 taps from Mesas. Its own dishes
 * and table on the shared mock; what it sells stays on its tablet (`keepSalesOnTablet`).
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

interface Setup {
  table: string;
  gringa: string;
  bistec: string;
}

async function makeSetup(page: Page): Promise<Setup> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (kitchen === undefined || category === undefined) throw new Error('No Cocina in the demo.');
  const setup = {
    table: await giveOwnTable(page),
    gringa: unique('Gringa'),
    bistec: unique('Bistec'),
  };
  for (const [name, price] of [
    [setup.gringa, 6500],
    [setup.bistec, 9500],
  ] as const) {
    const answer = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: category.id, price, station_id: kitchen.id },
    });
    expect(answer.ok()).toBe(true);
  }
  return setup;
}

/** A printer that records each kitchen ticket, as the native shell's driver would. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { printed: string[]; tamalPrinter: unknown };
    w.printed = [];
    w.tamalPrinter = {
      print: (job: { stationName: string }) => {
        w.printed.push(job.stationName);
        return Promise.resolve({ ok: true });
      },
    };
  });
}

const printed = (page: Page) =>
  page.evaluate(() => (window as unknown as { printed: string[] }).printed);
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const floor = (page: Page) => page.getByRole('region', { name: 'Mesas', exact: true });
const tile = (page: Page, table: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${table}$`) }),
  });

async function add(page: Page, name: string): Promise<void> {
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  await expect(ticket(page).locator('.pos-tline-main', { hasText: name })).toBeVisible();
}

test.describe('a main course held back stays "En espera" (#1714)', () => {
  test('hold and send in 2 taps, leave with no question, the tile, a restart, fire in 2 taps', async ({
    page,
  }) => {
    const setup = await makeSetup(page);
    await plugPrinter(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await tile(page, setup.table).click();
    await expect(page.getByRole('heading', { name: `Mesa ${setup.table}` })).toBeVisible();
    await add(page, setup.gringa);
    await add(page, setup.bistec);
    // The "added" notice moves the lines when it goes: tap the box once the screen settled.
    await expect(ticket(page).getByRole('button', { name: 'Enviar (2)' })).toBeVisible();
    await expect(ticket(page).getByTestId('hold-line')).toHaveCount(2);

    let taps = 0;
    const tapOn = async (target: Locator) => {
      await target.click();
      taps += 1;
    };

    // Hold the main and send the starter: 2 taps.
    const box = ticket(page).getByRole('checkbox', { name: `Enviar ${setup.bistec}` });
    await tapOn(box);
    await expect(box).toHaveAttribute('aria-checked', 'false');
    await expect(ticket(page).getByTestId('line-waiting')).toHaveText('En espera');
    const some = ticket(page).getByRole('button', { name: /Enviar \(1\) · 1 en espera/ });
    await expect(some).toBeEnabled();
    await tapOn(some);
    expect(taps).toBe(2);
    await expect(page.getByTestId('sent-toast')).toContainText('enviado a Cocina');
    await expect.poll(() => printed(page)).toEqual(['Cocina']);

    // On Mesas (or back to it with no question): the tile says the main waits on purpose.
    if (await page.getByRole('heading', { name: `Mesa ${setup.table}` }).isVisible()) {
      await page.getByRole('button', { name: 'Volver a las mesas' }).click();
    }
    await expect(page.getByTestId('leave-unsent')).toHaveCount(0);
    await expect(floor(page)).toBeVisible();
    await expect(
      tile(page, setup.table).getByTestId('tile-waiting').locator('[aria-hidden="true"]'),
    ).toHaveText(/^1 en espera( · \d+ min)?$/);
    await expect(tile(page, setup.table)).not.toContainText('sin enviar');

    // Reopened: the single held main keeps its box, its chip and "Enviar en espera (1)".
    await tile(page, setup.table).click();
    const fire = ticket(page).getByRole('button', { name: /Enviar en espera \(1\)/ });
    await expect(fire).toBeEnabled();
    await expect(ticket(page).getByTestId('line-waiting')).toHaveText('En espera');
    await expect(
      ticket(page).getByRole('checkbox', { name: `Enviar ${setup.bistec}` }),
    ).toHaveAttribute('aria-checked', 'false');
    // Leaving with only the held main: no "sin enviar" question.
    await page.getByRole('button', { name: 'Volver a las mesas' }).click();
    await expect(floor(page)).toBeVisible();
    await expect(page.getByTestId('leave-unsent')).toHaveCount(0);

    // A restart keeps it.
    await page.reload();
    await enter(page, 'Ana', '3333');
    await expect(
      tile(page, setup.table).getByTestId('tile-waiting').locator('[aria-hidden="true"]'),
    ).toHaveText(/^1 en espera( · \d+ min)?$/);

    // Fire it later: open the table, "Enviar en espera" = 2 taps.
    taps = 0;
    await tapOn(tile(page, setup.table));
    const later = ticket(page).getByRole('button', { name: /Enviar en espera \(1\)/ });
    await expect(later).toBeEnabled();
    await tapOn(later);
    expect(taps).toBe(2);
    await expect(page.getByTestId('sent-toast')).toContainText('enviado a Cocina');
    await expect.poll(() => printed(page)).toEqual(['Cocina']);
    await expect(tile(page, setup.table).getByTestId('tile-waiting')).toHaveCount(0);
  });

  test('a new dish beside held ones: Enviar sends only the new one', async ({ page }) => {
    const setup = await makeSetup(page);
    await plugPrinter(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await tile(page, setup.table).click();
    await expect(page.getByRole('heading', { name: `Mesa ${setup.table}` })).toBeVisible();
    await add(page, setup.bistec);
    await add(page, setup.gringa);
    await expect(ticket(page).getByRole('button', { name: 'Enviar (2)' })).toBeVisible();
    const box = ticket(page).getByRole('checkbox', { name: `Enviar ${setup.bistec}` });
    await box.click();
    await expect(box).toHaveAttribute('aria-checked', 'false');
    // Leave and come back: the hold is still there, and Enviar leaves it out.
    await page.getByRole('button', { name: 'Volver a las mesas' }).click();
    const ask = page.getByTestId('leave-unsent');
    await expect(ask).toBeVisible();
    await expect(page.getByRole('dialog')).toContainText('Hay 1 platillo sin enviar');
    await ask.getByRole('button', { name: 'Dejar sin enviar' }).click();
    await expect(floor(page)).toBeVisible();
    await tile(page, setup.table).click();
    const send = ticket(page).getByRole('button', { name: /Enviar \(1\) · 1 en espera/ });
    await expect(send).toBeEnabled();
    await send.click();
    await expect(page.getByTestId('sent-toast')).toContainText('enviado a Cocina');
    await expect.poll(() => printed(page)).toEqual(['Cocina']);
    if (await page.getByRole('heading', { name: `Mesa ${setup.table}` }).isVisible()) {
      await page.getByRole('button', { name: 'Volver a las mesas' }).click();
    }
    await expect(
      tile(page, setup.table).getByTestId('tile-waiting').locator('[aria-hidden="true"]'),
    ).toHaveText(/^1 en espera( · \d+ min)?$/);
  });
});
