import { randomUUID } from 'node:crypto';
import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1547: a waiter marks a dish "Alergia" with one chip of the note sheet; the Cocina screen of
 * another tablet shows it unmistakably, and its "Revisado" reaches the waiter's tablet as
 * "Revisado por cocina". Two tablets of their own (browser contexts) sharing a table only this
 * test has; the dish is made for the test and deleted after it.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

interface Shared {
  id: string;
  label: string;
}

/** A Salón table only this test's tablets have: each snapshot of theirs gets it, with one id. */
async function shareTable(context: BrowserContext, own: Shared): Promise<void> {
  await context.addInitScript((t) => {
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
}

const tableTile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const dishTile = (page: Page, dish: string) =>
  menu(page).locator('.pos-tile', { has: page.locator('b', { hasText: dish }) });

const opened: BrowserContext[] = [];
const dishIds: string[] = [];
const groupIds: string[] = [];

async function tablet(
  browser: Browser,
  baseURL: string | undefined,
  own: Shared,
  who: { name: string; pin: string },
): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: { width: 1280, height: 800 },
  });
  opened.push(context);
  await shareTable(context, own);
  const page = await context.newPage();
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  await expect(tableTile(page, own.label)).toBeVisible();
  return page;
}

test.describe('a dish marked Alergia and the kitchen\'s "Revisado" (#1547)', () => {
  test.setTimeout(150_000);
  // A tap on what is not there fails in its own time, so the clean-up below still has its own.
  test.use({ actionTimeout: 20_000 });
  test.afterEach(async ({ request }) => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
    // The dishes this test made leave the shared menu, whatever happened in it.
    for (const id of dishIds.splice(0)) {
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
    for (const id of groupIds.splice(0)) {
      await request.delete(`/v1/menu/modifier-groups/${id}`, { headers: OWNER });
    }
  });

  test('with a required group, choosing it never adds half the allergy', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const dish = unique('Enmolada');
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
    if (first === undefined) throw new Error('The demo menu has no categories.');
    const group = await page.request.post('/v1/menu/modifier-groups', {
      headers: OWNER,
      data: {
        name: unique('Tortilla'),
        min_select: 1,
        max_select: 1,
        options: [
          { name: 'Maíz', price_delta: 0 },
          { name: 'Harina', price_delta: 0 },
        ],
      },
    });
    expect(group.ok()).toBe(true);
    const groupId = ((await group.json()) as { id: string }).id;
    groupIds.push(groupId);
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: {
        name: dish,
        category_id: first.id,
        price: 9500,
        allergens: ['peanut', 'sesame'],
        modifier_group_ids: [groupId],
      },
    });
    expect(made.ok()).toBe(true);
    dishIds.push(((await made.json()) as { id: string }).id);

    const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    await tableTile(waiter, own.label).click();
    await expect(waiter.getByRole('heading', { name: `Mesa ${own.label}` })).toBeVisible();
    await menu(waiter).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await dishTile(waiter, dish).getByRole('button', { name: 'Nota' }).click();
    const sheet = waiter.getByRole('dialog', { name: dish });
    await sheet.getByRole('button', { name: 'Alergia: Cacahuate' }).click();
    // The tortilla chosen with one of two allergens marked: the sheet waits for the other.
    await sheet.getByLabel(/^Maíz/).click();
    await expect(sheet.getByLabel(/^Maíz/)).toBeChecked();
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Alergia: Ajonjolí' }).click();
    await sheet.getByRole('button', { name: 'Agregar', exact: true }).click();
    await expect(sheet).toBeHidden();
    const line = waiter.locator('.pos-tline', { hasText: dish });
    await expect(line).toContainText('Maíz');
    await expect(line.getByTestId('line-allergy')).toHaveText('Alergia: Cacahuate, Ajonjolí');
  });

  test('one chip marks it, Cocina shows it, and "Revisado" reaches the waiter', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const dish = unique('Mole');
    const single = unique('Pipián');
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
    if (first === undefined) throw new Error('The demo menu has no categories.');
    for (const [name, allergens] of [
      [dish, ['peanut', 'sesame']],
      [single, ['sesame']],
    ] as const) {
      const made = await page.request.post('/v1/menu/items', {
        headers: OWNER,
        data: { name, category_id: first.id, price: 9500, allergens },
      });
      expect(made.ok()).toBe(true);
      dishIds.push(((await made.json()) as { id: string }).id);
    }
    const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    const cook = await tablet(browser, baseURL, own, { name: 'Beto', pin: '2222' });
    await tableTile(waiter, own.label).click();
    await expect(waiter.getByRole('heading', { name: `Mesa ${own.label}` })).toBeVisible();
    const search = menu(waiter).getByRole('searchbox', { name: 'Buscar en el menú' });

    // A dish with one allergen: Nota, then its chip adds the dish marked (2 taps).
    await search.fill(single);
    await dishTile(waiter, single).getByRole('button', { name: 'Nota' }).click();
    const quick = waiter.getByRole('dialog', { name: single });
    await quick.getByRole('button', { name: 'Alergia: Ajonjolí' }).click();
    await expect(quick).toBeHidden();
    const ticketOf = (name: string) => waiter.locator('.pos-tline', { hasText: name });
    await expect(ticketOf(single).getByTestId('line-allergy')).toHaveText('Alergia: Ajonjolí');

    // A dish with two: the chips only mark, so a guest allergic to both never gets half the
    // allergy on a first tap; "Agregar" adds it.
    await search.fill(dish);
    await dishTile(waiter, dish).getByRole('button', { name: 'Nota' }).click();
    const sheet = waiter.getByRole('dialog', { name: dish });
    await expect(sheet.getByRole('group', { name: 'Alergia' })).toBeVisible();
    await sheet.getByRole('button', { name: 'Alergia: Cacahuate' }).click();
    await sheet.getByRole('button', { name: 'Alergia: Ajonjolí' }).click();
    await expect(sheet.getByRole('button', { name: 'Alergia: Ajonjolí' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await sheet.getByRole('button', { name: 'Agregar', exact: true }).click();
    await expect(sheet).toBeHidden();
    const line = ticketOf(dish).getByTestId('line-allergy');
    await expect(line).toHaveText('Alergia: Cacahuate, Ajonjolí');
    await waiter.getByRole('button', { name: /^Enviar \(/ }).click();
    await expect(waiter.getByText(/^Enviado \d/).last()).toBeVisible();

    // The other tablet's Cocina: the ticket says ALERGIA, under the dish, apart from the note.
    await navigation(cook).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(cook.getByTestId('cocina')).toBeVisible();
    const ticket = cook.getByTestId('cocina-ticket').filter({ hasText: dish });
    await expect(ticket).toBeVisible({ timeout: 40_000 });
    await expect(ticket.getByTestId('cocina-allergy-tag')).toHaveText('ALERGIA');
    await expect(ticket.getByTestId('cocina-allergy').filter({ hasText: 'Cacahuate' })).toHaveText(
      'ALERGIA: Cacahuate, Ajonjolí',
    );
    await expect(ticket.getByTestId('cocina-allergy')).toHaveCount(2);
    await ticket.getByRole('button', { name: `Alergia revisada: Mesa ${own.label}` }).click();
    await expect(ticket.getByTestId('cocina-checked')).toHaveText('Alergia revisada');

    // Back on the waiter's tablet, once both synced: "Revisado por cocina" on the dish.
    await expect(line.getByTestId('allergy-checked')).toHaveText('Revisado por cocina', {
      timeout: 40_000,
    });
    // The kitchen's ticket stays until "Listo": the mark is not a "Listo".
    await expect(ticket).toBeVisible();
  });
});
