import { expect, type Page, test } from './base';
import { backToTable, openOrder } from './helpers';
import {
  floorAsAna,
  makeDishes,
  menu,
  OWNER,
  openOwnTable,
  tapFace,
  ticket,
  unique,
} from './r6-helpers';

/**
 * "Repetir" after the owner took a dish off the menu (#2131, waiter loop r124): an archived dish
 * is named "ya no está en el menú", a dish marked agotado keeps "está agotado". Both dishes are
 * this test's own; the menu reporter archives them when the test ends.
 */

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

test('Repetir says an archived dish is off the menu, and a sold-out one is agotado', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1024, height: 768 });
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const kitchen = ((await stations.json()) as { items: { id: string; name: string }[] }).items.find(
    (s) => s.name === 'Cocina',
  );
  if (kitchen === undefined) throw new Error('The demo has no Cocina station.');
  const gringa = unique('Gringa');
  const cerveza = unique('Cerveza');
  const [gringaId, cervezaId] = await makeDishes(page, [gringa, cerveza], {
    station_id: kitchen.id,
  });
  await plugPrinter(page);
  const label = await floorAsAna(page);
  await openOwnTable(page, label);
  await tapFace(page, gringa);
  await tapFace(page, cerveza);
  await openOrder(page);
  await ticket(page).getByRole('button', { name: 'Enviar (2)' }).click();
  await backToTable(page);
  await openOrder(page);
  await expect(ticket(page).locator('.pos-tline.is-sent')).toHaveCount(2);

  // The owner archives one dish and marks the other agotado.
  const archived = await page.request.delete(`/v1/menu/items/${gringaId ?? ''}`, {
    headers: OWNER,
  });
  expect(archived.ok()).toBe(true);
  const marked = await page.request.patch(`/v1/menu/items/${cervezaId ?? ''}`, {
    headers: OWNER,
    data: { is_available: false },
  });
  expect(marked.ok()).toBe(true);

  // Wait until the tablet has both menu changes, then repeat the round: the archived tile is gone
  // and the sent beer reads agotado. The tablet can learn one before the other; a Repetir between
  // them would add the beer again (main run 53115053542).
  await expect(async () => {
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(gringa);
    // The tiles only: a search with no tile left also offers "Agregar «…» fuera de menú" (#1930).
    await expect(
      menu(page)
        .locator('.pos-items')
        .getByRole('button', { name: new RegExp(gringa) }),
    ).toHaveCount(0, { timeout: 2000 });
    await expect(
      ticket(page).locator('.pos-tline.is-sent').filter({ hasText: cerveza }),
    ).toContainText('Agotado', { timeout: 2000 });
  }).toPass({ timeout: 45_000 });
  await ticket(page)
    .getByRole('button', { name: /^Repetir/ })
    .click();
  const alert = page.getByRole('alert').filter({ hasText: 'No se repitió nada' });
  await expect(alert).toContainText(`${gringa} ya no está en el menú`);
  await expect(alert).toContainText(`${cerveza} está agotado`);
  await expect(alert).not.toContainText(`${gringa} está agotado`);
});
