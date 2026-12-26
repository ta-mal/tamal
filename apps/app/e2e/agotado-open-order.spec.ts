import { expect, type Page, test } from './base';
import { tapDish } from './helpers';
import { floorAsAna, makeDishes, menu, OWNER, openOwnTable, ticket, unique } from './r6-helpers';
import { addDish } from './ticket-helpers';

/**
 * A dish runs out while it is on an order nobody sent (#1623, waiter loop r15): the line wears
 * a red "Agotado", Enviar leaves it behind and says so, and "Cambiar" swaps it in two taps.
 * Every dish here is this test's own, and each one that was marked agotado is put back at the end.
 */

const marked: string[] = [];

async function setAvailable(page: Page, id: string, is_available: boolean): Promise<void> {
  const answer = await page.request.patch(`/v1/menu/items/${id}`, {
    headers: OWNER,
    data: { is_available },
  });
  expect(answer.ok()).toBe(true);
}

async function runOut(page: Page, id: string): Promise<void> {
  marked.push(id);
  await setAvailable(page, id, false);
}

/** The demo's kitchen station, so a send has somewhere to print. */
async function cocina(page: Page): Promise<string> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  if (kitchen === undefined) throw new Error('The demo has no Cocina station.');
  return kitchen.id;
}

/** A driver that records every ticket, as the native shell does. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { printed: string[]; tamalPrinter: unknown };
    w.printed = [];
    w.tamalPrinter = {
      print: (job: { stationName: string; ticket: { title: string } }) => {
        w.printed.push(`${job.stationName}|${job.ticket.title}`);
        return Promise.resolve({ ok: true });
      },
    };
  });
}
const printed = (page: Page) =>
  page.evaluate(() => (window as unknown as { printed: string[] }).printed);

async function start(page: Page, names: string[]): Promise<string[]> {
  await page.setViewportSize({ width: 1280, height: 800 });
  const station = await cocina(page);
  const ids = await makeDishes(page, names, { station_id: station });
  await plugPrinter(page);
  const label = await floorAsAna(page);
  await openOwnTable(page, label);
  return ids;
}

const line = (page: Page, name: string) => ticket(page).locator('.pos-tline', { hasText: name });

test.describe('a dish that runs out while it is on an unsent order (#1623)', () => {
  test.setTimeout(120_000);
  test.afterEach(async ({ request }) => {
    for (const id of marked.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_available: true } })
        .catch(() => undefined);
    }
  });

  test('the line wears a red Agotado the moment the dish runs out', async ({ page }) => {
    const gringa = unique('Gringa');
    const [id] = await start(page, [gringa]);
    await addDish(page, gringa, false);
    await expect(line(page, gringa)).toBeVisible();
    await expect(line(page, gringa).getByTestId('line-sold-out')).toHaveCount(0);
    await runOut(page, id ?? '');
    await expect(line(page, gringa).getByTestId('line-sold-out')).toContainText('Agotado', {
      timeout: 30_000,
    });
    await expect(ticket(page).getByTestId('sold-out-hint')).toContainText(
      '1 platillo agotado: quítalo o cámbialo',
    );
    // Nothing left to send: Enviar waits.
    await expect(ticket(page).getByRole('button', { name: /^Enviar/ })).toBeDisabled();
  });

  test('Enviar holds the sold-out line, sends the rest and says so', async ({ page }) => {
    const gringa = unique('Gringa');
    const taco = unique('Taco');
    const [gringaId] = await start(page, [gringa, taco]);
    await addDish(page, gringa, false);
    await addDish(page, taco, false);
    await runOut(page, gringaId ?? '');
    await expect(line(page, gringa).getByTestId('line-sold-out')).toBeVisible({ timeout: 30_000 });
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await expect(ticket(page).getByRole('alert')).toContainText(
      'Enviado a Cocina. 1 platillo agotado no se envió',
    );
    await expect.poll(() => printed(page)).toHaveLength(1);
    // The sold-out line is still unsent, the other one is sent.
    await expect(line(page, gringa).getByTestId('line-sold-out')).toBeVisible();
    await expect(line(page, taco).getByText(/^Enviado \d\d:\d\d$/)).toBeVisible();
  });

  test('Cambiar swaps the dish in 2 taps and keeps the note', async ({ page }) => {
    const gringa = unique('Gringa');
    const campechana = unique('Campechana');
    const [gringaId] = await start(page, [gringa, campechana]);
    await addDish(page, gringa, true);
    await expect(line(page, gringa)).toContainText('Sin cebolla');
    await runOut(page, gringaId ?? '');
    const swap = line(page, gringa).getByTestId('swap-line');
    await expect(swap).toBeVisible({ timeout: 30_000 });
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(campechana);
    const face = menu(page).getByRole('button', { name: campechana });
    await expect(face).toBeVisible();
    let taps = 0;
    await swap.click();
    taps += 1;
    await tapDish(face);
    taps += 1;
    await expect(line(page, campechana)).toContainText('Sin cebolla');
    await expect(line(page, campechana).getByTestId('line-sold-out')).toHaveCount(0);
    await expect(line(page, gringa)).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(taps).toBe(2);
    await expect(ticket(page).getByRole('button', { name: 'Enviar (1)' })).toBeEnabled();
  });
});
