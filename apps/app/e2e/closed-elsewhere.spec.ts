import { randomUUID } from 'node:crypto';
import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, openPay, pairByLink, tapDish } from './helpers';
import { closeOwnShift, openOwnShift } from './own-shift';
import { expectNoSideScroll, makeDishes, shot, unique } from './r6-helpers';

/**
 * D32 (design 9 and 10): another device closes the check this one has open. A panel takes the
 * place of the order: "Otro equipo cerró esta cuenta", a button that opens another check on the
 * same table, and a way back to Mesas. What this device added after that close is saved on the
 * closed check; the panel says so only then. The mock is shared, so the two tablets share a table
 * that exists only for this test.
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

async function add(page: Page, dish: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
}

const opened: BrowserContext[] = [];

async function tablet(
  browser: Browser,
  baseURL: string | undefined,
  own: Shared,
  who: { name: string; pin: string },
  size: { width: number; height: number },
): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: size,
  });
  opened.push(context);
  await shareTable(context, own);
  const page = await context.newPage();
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  await expect(tile(page, own.label)).toBeVisible({ timeout: 30_000 });
  return page;
}

/** The cashier charges the table's check in cash. */
async function charge(cashier: Page, own: Shared): Promise<void> {
  await tile(cashier, own.label).click();
  await openPay(cashier, cashier.getByRole('button', { name: /^Cobrar/ }));
  const pay = cashier.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByLabel('Recibido').fill('200');
  await pay.getByRole('button', { name: /^Cobrar \$/ }).click();
  await cashier.getByRole('button', { name: 'Listo' }).click();
}

/** Closes the cashier's own drawer: $50.00 float + the $45.00 charged (the change is given back). */
const closeDrawer = (cashier: Page) =>
  closeOwnShift(cashier, { '$50.00': '1', '$20.00': '2', '$5.00': '1' }, '$95.00');

for (const size of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  test.describe(`closed on another device at ${size.width}x${size.height}`, () => {
    test.setTimeout(150_000);
    test.afterEach(async () => {
      await Promise.all(opened.splice(0).map((context) => context.close()));
    });

    test('the waiter gets the panel, opens another check on the same table', async ({
      page,
      browser,
      baseURL,
    }) => {
      const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
      const [taco] = await makeDishes(page, [unique('Taco')]);
      expect(taco).toBeDefined();
      const name = (
        (await (
          await page.request.get(`/v1/menu/items/${taco ?? ''}`, {
            headers: { Authorization: 'Bearer mock-owner' },
          })
        ).json()) as { name: string }
      ).name;
      const cashier = await tablet(
        browser,
        baseURL,
        own,
        { name: 'Beto', pin: '2222' },
        { width: 1280, height: 800 },
      );
      await openOwnShift(cashier); // TM-2050: its cash goes into its own drawer
      const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' }, size);
      await tile(waiter, own.label).click();
      await waiter.getByRole('button', { name: '3 personas' }).click();
      await add(waiter, name);
      await expect(tile(cashier, own.label)).toContainText('$45.00', { timeout: 30_000 });
      await charge(cashier, own);

      const panel = waiter.getByTestId('closed-elsewhere');
      await expect(panel).toBeVisible({ timeout: 30_000 });
      await expect(panel).toContainText('Otro equipo cerró esta cuenta');
      await expect(panel).toContainText('Ya no se puede agregar nada a esta cuenta.');
      await expectNoSideScroll(waiter);
      await shot(waiter, `closed-elsewhere-${size.width}`);
      await panel.getByRole('button', { name: `Abrir otra cuenta en Mesa ${own.label}` }).click();
      await expect(waiter.getByRole('heading', { name: `Mesa ${own.label}` })).toBeVisible();
      await expect(menu(waiter)).toBeVisible();
      await expect(waiter.getByTestId('closed-elsewhere')).toHaveCount(0);
      if (size.width > 720) await expect(waiter.getByTestId('order-total')).toHaveText('$0.00');
      await closeDrawer(cashier);
    });

    test('what the waiter added after the close is said to be saved; Volver goes to Mesas', async ({
      page,
      browser,
      baseURL,
    }) => {
      const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
      const [taco, cola] = await makeDishes(page, [unique('Taco'), unique('Cola')]);
      const nameOf = async (id: string | undefined) =>
        (
          (await (
            await page.request.get(`/v1/menu/items/${id ?? ''}`, {
              headers: { Authorization: 'Bearer mock-owner' },
            })
          ).json()) as { name: string }
        ).name;
      const [tacoName, colaName] = [await nameOf(taco), await nameOf(cola)];
      const cashier = await tablet(
        browser,
        baseURL,
        own,
        { name: 'Beto', pin: '2222' },
        { width: 1280, height: 800 },
      );
      await openOwnShift(cashier);
      const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' }, size);
      await tile(waiter, own.label).click();
      await waiter.getByRole('button', { name: '3 personas' }).click();
      await add(waiter, tacoName);
      await expect(tile(cashier, own.label)).toContainText('$45.00', { timeout: 30_000 });
      // The waiter's tablet loses the network, the cashier charges, then the waiter adds a dish.
      await waiter.context().setOffline(true);
      await charge(cashier, own);
      await expect
        .poll(async () => (await tile(cashier, own.label).textContent()) ?? '', { timeout: 30_000 })
        .toContain('Libre');
      await add(waiter, colaName);
      await waiter.context().setOffline(false);

      const panel = waiter.getByTestId('closed-elsewhere');
      await expect(panel).toBeVisible({ timeout: 45_000 });
      await expect(panel).toContainText('Lo que agregaste aquí se guardó y el gerente lo revisa.');
      await panel.getByRole('button', { name: 'Volver a las mesas' }).click();
      await expect(tile(waiter, own.label)).toContainText('Libre', { timeout: 30_000 });
      await closeDrawer(cashier);
    });
  });
}
