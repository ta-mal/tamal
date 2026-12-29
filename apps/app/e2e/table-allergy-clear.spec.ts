import { randomUUID } from 'node:crypto';
import { expect, test } from './base';
import { addedNoticeGone, enter, firstDishSaved, pairByLink, typePin } from './helpers';

/**
 * TM-2089 (proposed, recommended default, waiter loop r111): a wrong allergy chip comes off.
 * Before Enviar one tap on its "×" takes it off (no PIN, "Deshacer" offered); after Enviar the
 * same "×" asks a manager's PIN (Marisol, 1111), and the header stops saying the allergy. The
 * test has its own table (only its tablet holds it) and its own dish, deleted after it.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const dishIds: string[] = [];

test.describe('taking a table’s allergy off (TM-2089)', () => {
  test.setTimeout(150_000);
  test.use({ actionTimeout: 20_000 });
  test.afterEach(async ({ request }) => {
    for (const id of dishIds.splice(0)) {
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });

  test('× before Enviar takes it off alone; after Enviar it asks the manager’s PIN', async ({
    page,
  }) => {
    const own = { id: randomUUID(), label: `Q${Math.random().toString(36).slice(2, 7)}` };
    const dish = `Sope ${Math.random().toString(36).slice(2, 7)}`;
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
    if (first === undefined) throw new Error('The demo menu has no categories.');
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name: dish, category_id: first.id, price: 9500, allergens: [] },
    });
    expect(made.ok()).toBe(true);
    dishIds.push(((await made.json()) as { id: string }).id);

    // A Salón table only this tablet has: each snapshot of its own gets it, with one id.
    await page.addInitScript((t) => {
      const send = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const response = await send(input, init);
        const url = input instanceof Request ? input.url : String(input);
        if (!new URL(url, window.location.href).pathname.endsWith('/v1/pos/snapshot')) {
          return response;
        }
        if (!response.ok) return response;
        const body = (await response.clone().json()) as {
          areas: { id: string }[];
          tables: Record<string, unknown>[];
        };
        const [area] = body.areas;
        if (area === undefined) return response;
        body.tables.push({
          id: t.id,
          area_id: area.id,
          label: t.label,
          seats: 4,
          sort_order: 1000,
          is_active: true,
          version: 1,
        });
        return new Response(JSON.stringify(body), {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      };
    }, own);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    const tile = page.locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${own.label}$`) }),
    });
    await expect(tile).toBeVisible();
    await tile.click();
    await expect(page.getByRole('heading', { name: `Mesa ${own.label}` })).toBeVisible();
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await menu
      .locator('.pos-tile', { has: page.locator('b', { hasText: dish }) })
      .locator('.pos-item')
      .click();
    await firstDishSaved(page);
    await addedNoticeGone(page, dish);

    const header = page.getByTestId('table-allergy');
    const mark = async (): Promise<void> => {
      await expect(header).toBeEnabled();
      await header.click();
      const sheet = page.getByRole('dialog', { name: 'Alergia en la mesa' });
      await sheet.getByRole('button', { name: 'Nueces', exact: true }).click();
      await sheet.getByRole('button', { name: 'Marcar alergia' }).click();
      await expect(sheet).toBeHidden();
      await expect(header).toHaveText('Alergia: Nueces');
    };

    // Before Enviar: Alergia, ×: no PIN, the header is plain again and "Deshacer" is offered.
    await mark();
    await header.click();
    const sheet = page.getByRole('dialog', { name: 'Alergia en la mesa' });
    await expect(sheet.getByText('Toca × para quitar una alergia mal marcada.')).toBeVisible();
    // The server must hold this clear before the send arrives: a clear that comes in the same push
    // as a send is marked unproven (the safe side) and the allergy stays.
    const clearPushed = page.waitForResponse(
      (r) =>
        r.url().endsWith('/v1/pos/sync/push') &&
        r.ok() &&
        (r.request().postData() ?? '').includes('table_allergy_cleared'),
      { timeout: 30_000 },
    );
    await sheet.getByRole('button', { name: 'Quitar Nueces' }).click();
    await expect(sheet).toBeHidden();
    await expect(header).toHaveText('Alergia');
    await expect(page.getByTestId('table-allergy-undo')).toContainText(
      'Se quitó la alergia a Nueces',
    );
    await clearPushed;

    // After Enviar: the same × asks a manager's PIN; the last digit applies it.
    await mark();
    // The server must hold the send before the clear arrives: a clear that comes in the same push
    // as the send is marked unproven (the safe side), and would never count.
    const sendPushed = page.waitForResponse(
      (r) =>
        r.url().endsWith('/v1/pos/sync/push') &&
        r.ok() &&
        (r.request().postData() ?? '').includes('"sent"'),
      { timeout: 30_000 },
    );
    await page.getByRole('button', { name: /^Enviar \(/ }).click();
    await sendPushed;
    await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
    await header.click();
    await expect(
      sheet.getByText('Una alergia enviada a cocina solo la quita un gerente.'),
    ).toBeVisible();
    await sheet.getByRole('button', { name: 'Quitar Nueces' }).click();
    const marisol = sheet.getByRole('radio', { name: 'Marisol' });
    if (await marisol.isVisible()) await marisol.click();
    await expect(
      sheet.getByText(/Gerente: escribe tu PIN para quitar la alergia a Nueces/),
    ).toBeVisible();
    await typePin(page, '1111');
    await expect(sheet).toBeHidden();
    // After Enviar the clear takes effect only once the mock answered it: the header changes then
    // (until then it still says Nueces and the kitchen keeps seeing the allergy).
    await expect(header).toHaveText('Alergia', { timeout: 15_000 });
  });
});
