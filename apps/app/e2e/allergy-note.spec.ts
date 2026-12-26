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
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
  });

  test('one chip marks it, Cocina shows it, and "Revisado" reaches the waiter', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const dish = unique('Mole');
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
    if (first === undefined) throw new Error('The demo menu has no categories.');
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name: dish, category_id: first.id, price: 9500, allergens: ['peanut', 'sesame'] },
    });
    expect(made.ok()).toBe(true);
    const dishId = ((await made.json()) as { id: string }).id;
    try {
      const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
      const cook = await tablet(browser, baseURL, own, { name: 'Beto', pin: '2222' });

      // The waiter: Nota, then the red "Cacahuate" chip adds the dish marked (one tap).
      await tableTile(waiter, own.label).click();
      await expect(waiter.getByRole('heading', { name: `Mesa ${own.label}` })).toBeVisible();
      await menu(waiter).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
      await dishTile(waiter, dish).getByRole('button', { name: 'Nota' }).click();
      const sheet = waiter.getByRole('dialog', { name: dish });
      await expect(sheet.getByRole('group', { name: 'Alergia' })).toBeVisible();
      await sheet.getByRole('button', { name: 'Alergia: Cacahuate' }).click();
      await expect(sheet).toBeHidden();
      const line = waiter.getByTestId('line-allergy');
      await expect(line).toHaveText('Alergia: Cacahuate');
      await waiter.getByRole('button', { name: /^Enviar \(/ }).click();
      await expect(waiter.getByText(/^Enviado \d/).last()).toBeVisible();

      // The other tablet's Cocina: the ticket says ALERGIA, under the dish, apart from the note.
      await navigation(cook).getByRole('button', { name: 'Cocina', exact: true }).click();
      await expect(cook.getByTestId('cocina')).toBeVisible();
      const ticket = cook.getByTestId('cocina-ticket').filter({ hasText: dish });
      await expect(ticket).toBeVisible({ timeout: 40_000 });
      await expect(ticket.getByTestId('cocina-allergy-tag')).toHaveText('ALERGIA');
      await expect(ticket.getByTestId('cocina-allergy')).toHaveText('ALERGIA: Cacahuate');
      await ticket.getByRole('button', { name: `Alergia revisada: Mesa ${own.label}` }).click();
      await expect(ticket.getByTestId('cocina-checked')).toHaveText('Alergia revisada');

      // Back on the waiter's tablet, once both synced: "Revisado por cocina" on the dish.
      await expect(line.getByTestId('allergy-checked')).toHaveText('Revisado por cocina', {
        timeout: 40_000,
      });
      // The kitchen's ticket stays until "Listo": the mark is not a "Listo".
      await expect(ticket).toBeVisible();
    } finally {
      await page.request.delete(`/v1/menu/items/${dishId}`, { headers: OWNER });
    }
  });
});
