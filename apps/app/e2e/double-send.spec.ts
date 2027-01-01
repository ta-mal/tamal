import { randomUUID } from 'node:crypto';
import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, pairByLink, tapDish } from './helpers';
import { makeDishes, unique } from './r6-helpers';
import { navigation } from './shell-helpers';

/**
 * TM-2126 (waiter loop r122): Ana and Marisol both have Mesa X open with one unsent dish, and
 * both tap "Enviar" before Marisol's tablet hears of Ana's send (here it is offline for that
 * moment; a slow link or two taps 1.5 s apart do the same). Cocina gets one ticket for the dish,
 * no "Adición", and Marisol's tablet says "Mesa X: Ana ya envió esto." once the pull brings Ana's
 * send. The two tablets share a table that exists only for this test.
 */

interface Shared {
  id: string;
  label: string;
}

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

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const sendButton = (page: Page) => page.getByRole('button', { name: /^Enviar \(/ });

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
    viewport: { width: 1024, height: 768 },
  });
  opened.push(context);
  await shareTable(context, own);
  const page = await context.newPage();
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  await expect(tile(page, own.label)).toBeVisible({ timeout: 30_000 });
  return page;
}

/** Taps "Enviar (1)" and waits until the order says the dish went (no printer: it stays). */
async function send(page: Page): Promise<void> {
  await sendButton(page).click();
  await expect(sendButton(page)).toHaveCount(0);
  await expect(page.getByText(/^Enviado \d/).last()).toBeVisible();
}

test.describe('two tablets tap Enviar on one table (TM-2126)', () => {
  test.setTimeout(150_000);
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
  });

  test('Cocina gets one ticket and the second tablet is told', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const dish = unique('Gringa');
    await makeDishes(page, [dish]);
    const ana = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    const marisol = await tablet(browser, baseURL, own, { name: 'Marisol', pin: '1111' });

    await tile(ana, own.label).click();
    await menu(ana).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu(ana).getByRole('button', { name: new RegExp(dish) }));
    await expect(sendButton(ana)).toHaveText(/^Enviar \(1\)/);
    // Marisol's tablet gets the unsent dish, opens the table and sees "Enviar (1)" too.
    await expect(tile(marisol, own.label)).toContainText('1 sin enviar', { timeout: 30_000 });
    await tile(marisol, own.label).click();
    await expect(sendButton(marisol)).toHaveText(/^Enviar \(1\)/);
    await expect(marisol.locator('.pos-tline-name', { hasText: dish })).toBeVisible();

    // Marisol's tablet does not hear of Ana's send before she taps hers.
    await marisol.context().setOffline(true);
    await send(ana);
    await send(marisol);
    await marisol.context().setOffline(false);

    const notice = marisol.getByTestId('join-notice');
    await expect(notice).toHaveText(`Mesa ${own.label}: Ana ya envió esto.`, { timeout: 45_000 });

    // Marisol's tablet now holds both sends: its Cocina draws the dish once.
    await navigation(marisol).getByRole('button', { name: 'Cocina', exact: true }).click();
    await expect(marisol.getByTestId('cocina')).toBeVisible();
    const tickets = marisol.getByTestId('cocina-ticket').filter({ hasText: dish });
    await expect(tickets).toHaveCount(1);
    await expect(tickets).toContainText(`Mesa ${own.label}`);
    await expect(tickets).not.toContainText('Adición');
  });
});
