import { randomUUID } from 'node:crypto';
import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, leaveOrder, pairByLink, tapDish } from './helpers';
import { makeDishes, menu, shot, unique } from './r6-helpers';

/**
 * TM-2337 (proposed, recommended default "mesa-recibida", blind loop r173, design 08 section 5.7):
 * two tablets, Ana's and Beto's, share a table that exists only for this test. Ana rings a dish,
 * leaves it unsent and hands the table to Beto (3 taps). Beto's tablet, open on Mesas, shows
 * "Ana te pasó la Mesa X · 1 sin enviar" until he taps it, his tile reads "te la pasó Ana", and
 * the tap opens the table; both go away. Chromium only.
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

test.describe('a table handed over is told to the waiter who gets it (TM-2337)', () => {
  test.setTimeout(170_000);
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close().catch(() => undefined)));
  });

  test('Beto sees the notice and the tile line, and one tap opens the table', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const [taco] = await makeDishes(page, [unique('Taco')]);
    const dish = (
      (await (
        await page.request.get(`/v1/menu/items/${taco ?? ''}`, {
          headers: { Authorization: 'Bearer mock-owner' },
        })
      ).json()) as { name: string }
    ).name;

    const beto = await tablet(browser, baseURL, own, { name: 'Beto', pin: '2222' });
    const ana = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    // Ana rings a dish and leaves it unsent.
    await tile(ana, own.label).click();
    await menu(ana).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
    await tapDish(menu(ana).getByRole('button', { name: new RegExp(dish) }));
    await leaveOrder(ana);
    // Beto has read the floor with the table Ana's: nothing told yet.
    await expect(tile(beto, own.label)).toContainText('Ana', { timeout: 30_000 });
    await expect(beto.getByTestId('received-notice')).toHaveCount(0);

    // Ana hands it to Beto from Mesas.
    await ana.getByRole('button', { name: `Acciones de Mesa ${own.label}` }).click();
    const sheet = ana.getByRole('dialog', { name: `Mesa ${own.label}` });
    await sheet.getByRole('button', { name: 'Cambiar mesero' }).click();
    await sheet.getByRole('button', { name: 'Beto', exact: true }).click();

    // Beto's tablet: the notice stays, the tile says who, the tap opens the table.
    const notice = beto.getByTestId('received-notice');
    await expect(notice).toHaveText(`Ana te pasó la Mesa ${own.label} · 1 sin enviar`, {
      timeout: 30_000,
    });
    await expect(tile(beto, own.label).getByTestId('tile-received')).toHaveText('te la pasó Ana');
    await shot(beto, 'mesa-recibida-notice');
    await notice.click();
    await expect(beto.getByRole('heading', { name: `Mesa ${own.label}` })).toBeVisible();
    await expect(notice).toHaveCount(0);
    await leaveOrder(beto);
    await expect(tile(beto, own.label)).toBeVisible();
    await expect(tile(beto, own.label).getByTestId('tile-received')).toHaveCount(0);
    await expect(notice).toHaveCount(0);
  });
});
