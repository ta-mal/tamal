import { randomUUID } from 'node:crypto';
import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { addedNoticeGone, enter, firstDishSaved, pairByLink } from './helpers';
import { navigation } from './shell-helpers';

/**
 * #1775 (proposed, recommended default, waiter loop r39): a guest's nut allergy. The kitchen bar
 * names the allergen ("ALERGIA: Cacahuate", never "Otra (ver nota)"); Cacahuate is one chip on a
 * dish whose menu lists nothing; a typed allergy comes back as a chip; and "Alergia" in the
 * order's header marks the whole table once, so every dish, sent before or after, carries it on
 * the other tablet's Cocina. Taps are counted. Each test has its own table and tablets (browser
 * contexts); the dishes are made for it and deleted after it.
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

/** Dishes made for the test (deleted after it), with the allergens their menu lists. */
async function makeDishes(page: Page, dishes: [string, string[]][]): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  for (const [name, allergens] of dishes) {
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name, category_id: first.id, price: 9500, allergens },
    });
    expect(made.ok()).toBe(true);
    dishIds.push(((await made.json()) as { id: string }).id);
  }
}

/** The waiter's taps, counted. */
function counter() {
  let taps = 0;
  return {
    tap: async (target: ReturnType<Page['locator']>) => {
      taps += 1;
      await target.click();
    },
    get taps() {
      return taps;
    },
  };
}

async function openTable(waiter: Page, own: Shared): Promise<void> {
  await tableTile(waiter, own.label).click();
  await expect(waiter.getByRole('heading', { name: `Mesa ${own.label}` })).toBeVisible();
  await expect(menu(waiter)).toBeVisible();
}

async function send(waiter: Page): Promise<void> {
  await waiter.getByRole('button', { name: /^Enviar \(/ }).click();
  await expect(waiter.getByText(/^Enviado \d/).last()).toBeVisible();
}

test.describe('a guest’s allergy, named in the kitchen and marked once for the table (#1775)', () => {
  test.setTimeout(150_000);
  test.use({ actionTimeout: 20_000 });
  test.afterEach(async ({ request }) => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
    for (const id of dishIds.splice(0)) {
      await request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  });

  test('Cacahuate on a dish that lists none, a typed allergy as a chip, and the bar', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `A${Math.random().toString(36).slice(2, 7)}` };
    const plain = unique('Sope');
    const second = unique('Huarache');
    await makeDishes(page, [
      [plain, []],
      [second, []],
    ]);
    const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    const cook = await tablet(browser, baseURL, own, { name: 'Beto', pin: '2222' });
    await openTable(waiter, own);
    const search = menu(waiter).getByRole('searchbox', { name: 'Buscar en el menú' });
    const line = (dish: string) => waiter.locator('.pos-tline', { hasText: dish });

    // Nota, Cacahuate, Agregar: 3 taps, no typing, on a dish whose menu lists no allergen.
    const count = counter();
    await search.fill(plain);
    await count.tap(dishTile(waiter, plain).getByRole('button', { name: 'Nota' }));
    const sheet = waiter.getByRole('dialog', { name: plain });
    await expect(sheet.getByRole('group', { name: 'Alergia' })).toBeVisible();
    await count.tap(sheet.getByRole('button', { name: 'Alergia: Cacahuate' }));
    await expect(sheet.getByRole('button', { name: 'Alergia: Cacahuate' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await count.tap(sheet.getByRole('button', { name: 'Agregar', exact: true }));
    await expect(sheet).toBeHidden();
    expect(count.taps).toBe(3);
    await expect(line(plain).getByTestId('line-allergy')).toHaveText('Alergia: Cacahuate');
    // No line is tapped in this test, so the "added" notice can stay.
    await firstDishSaved(waiter);

    // "Otra" with a typed allergy; the next dish offers it as a chip (one tap).
    await search.fill(second);
    await dishTile(waiter, second).getByRole('button', { name: 'Nota' }).click();
    const typed = waiter.getByRole('dialog', { name: second });
    await typed.getByRole('button', { name: 'Alergia: Otra' }).click();
    await typed.locator('input.pos-input').fill('Fresa');
    await typed.getByRole('button', { name: 'Agregar', exact: true }).click();
    await expect(typed).toBeHidden();
    await expect(line(second).getByTestId('line-allergy')).toHaveText('Alergia: Fresa');

    await search.fill(plain);
    const again = counter();
    await again.tap(dishTile(waiter, plain).getByRole('button', { name: 'Nota' }));
    const next = waiter.getByRole('dialog', { name: plain });
    const chip = next.getByRole('button', { name: 'Alergia: Fresa (escrita antes)' });
    await expect(chip).toBeVisible();
    await again.tap(chip);
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await again.tap(next.getByRole('button', { name: 'Agregar', exact: true }));
    await expect(next).toBeHidden();
    expect(again.taps).toBe(3);
    await expect(line(plain).getByTestId('line-allergy').last()).toHaveText('Alergia: Fresa');
    await send(waiter);

    // The other tablet's Cocina names the allergen in the bar: never "Otra (ver nota)".
    await navigation(cook).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(cook.getByTestId('cocina')).toBeVisible();
    const ticket = cook.getByTestId('cocina-ticket').filter({ hasText: second });
    await expect(ticket).toBeVisible({ timeout: 40_000 });
    const bars = ticket.getByTestId('cocina-allergy');
    await expect(bars).toHaveText(['ALERGIA: Cacahuate', 'ALERGIA: Fresa', 'ALERGIA: Fresa']);
    await expect(ticket).not.toContainText('Otra (ver nota)');
  });

  test('"Alergia" in the header marks the table once: every dish carries it in the kitchen', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `A${Math.random().toString(36).slice(2, 7)}` };
    const gringa = unique('Gringa');
    const taco = unique('Taco');
    await makeDishes(page, [
      [gringa, ['milk', 'gluten']],
      [taco, []],
    ]);
    const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    const cook = await tablet(browser, baseURL, own, { name: 'Beto', pin: '2222' });
    await openTable(waiter, own);
    const search = menu(waiter).getByRole('searchbox', { name: 'Buscar en el menú' });

    // A first dish, sent before the mark.
    await search.fill(gringa);
    await dishTile(waiter, gringa).locator('.pos-item').click();
    await firstDishSaved(waiter);
    await addedNoticeGone(waiter, gringa);
    await send(waiter);

    // Alergia, Cacahuate, Marcar alergia: 3 taps, once for the table.
    const count = counter();
    const header = waiter.getByTestId('table-allergy');
    await expect(header).toBeEnabled();
    await count.tap(header);
    const sheet = waiter.getByRole('dialog', { name: 'Alergia en la mesa' });
    await count.tap(sheet.getByRole('button', { name: 'Cacahuate', exact: true }));
    await count.tap(sheet.getByRole('button', { name: 'Marcar alergia' }));
    await expect(sheet).toBeHidden();
    expect(count.taps).toBe(3);
    await expect(header).toHaveText('Alergia: Cacahuate');

    // A dish added after it takes no allergy tap at all.
    await search.fill(taco);
    await dishTile(waiter, taco).locator('.pos-item').click();
    await addedNoticeGone(waiter, taco);
    await send(waiter);

    // On the other tablet's Cocina, both tickets say it on their dish, and "Revisado" is there.
    await navigation(cook).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(cook.getByTestId('cocina')).toBeVisible();
    for (const dish of [gringa, taco]) {
      const ticket = cook.getByTestId('cocina-ticket').filter({ hasText: dish });
      await expect(ticket).toBeVisible({ timeout: 40_000 });
      await expect(ticket.getByTestId('cocina-allergy')).toHaveText('ALERGIA: Cacahuate', {
        timeout: 40_000,
      });
      await expect(ticket.getByTestId('cocina-allergy-tag')).toHaveText('ALERGIA');
    }
    const first = cook.getByTestId('cocina-ticket').filter({ hasText: gringa });
    await first.getByRole('button', { name: `Alergia revisada: Mesa ${own.label}` }).click();
    await expect(first.getByTestId('cocina-checked')).toHaveText('Alergia revisada');

    // The waiter's note sheet says the table's allergy above the chips.
    await dishTile(waiter, taco).getByRole('button', { name: 'Nota' }).click();
    const note = waiter.getByRole('dialog', { name: taco });
    await expect(note.getByTestId('allergy-at-table')).toHaveText('En la mesa: Cacahuate');
  });
});
