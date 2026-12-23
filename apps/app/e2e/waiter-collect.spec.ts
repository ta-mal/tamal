import { expect, type Page, test } from '@playwright/test';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  orderOpened,
  pairByLink,
  tapDish,
} from './helpers';
import { withLocationLock } from './locationLock';

/**
 * #1250: "Los meseros pueden cobrar" (a setting of the location, off by default). A waiter at the
 * table collects in three taps (the table, Cobrar, Exacto), like the cashier; with the setting
 * off she has no Cobrar at all. Ana is a waiter (PIN 3333). The mock has one location that every
 * spec shares, so the test holds the location lock and puts the setting back when it ends.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });

async function locationUrl(page: Page): Promise<string> {
  const answer = await page.request.get('/v1/locations', { headers: OWNER });
  const [first] = ((await answer.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo has no location.');
  return `/v1/locations/${first.id}`;
}

async function setCollect(page: Page, url: string, on: boolean) {
  const done = await page.request.patch(url, { headers: OWNER, data: { waiters_collect: on } });
  expect(done.ok()).toBe(true);
}

/** What the native shell does: takes every document, so a send returns to Mesas. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

/** Ana on Mesas with a $210.00 check, sent, on a table of her own. */
async function floorWithCheck(page: Page): Promise<string> {
  const label = await giveOwnTable(page);
  const name = unique('Costilla');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 21000 },
  });
  expect(made.ok()).toBe(true);
  await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await floorDrawn(page);
  await table(page, label).click();
  await orderOpened(page);
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$210.00');
  await page
    .getByRole('region', { name: 'Pedido', exact: true })
    .getByRole('button', { name: /^Enviar/ })
    .click();
  await expect(table(page, label)).toContainText('$210.00');
  return label;
}

for (const [name, viewport] of [
  ['phone 390x844', { width: 390, height: 844 }],
  ['tablet 1280x800', { width: 1280, height: 800 }],
] as const) {
  test.describe(`a waiter collects at the table, ${name} (#1250)`, () => {
    test.use({ viewport });

    test('with the setting on: table, Cobrar, Exacto, and the table is free', async ({ page }) => {
      test.setTimeout(180_000);
      await withLocationLock(async () => {
        const url = await locationUrl(page);
        await setCollect(page, url, true);
        try {
          const own = await floorWithCheck(page);
          await table(page, own).click(); // tap 1
          await page.getByRole('button', { name: 'Cobrar $210.00' }).click(); // tap 2
          await expect(pay(page).getByRole('radio', { name: 'Efectivo' })).toBeChecked();
          await pay(page).getByRole('button', { name: 'Exacto', exact: true }).click(); // tap 3
          await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
          await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
          await expect(table(page, own)).toContainText('Libre');
        } finally {
          await setCollect(page, url, false);
        }
      });
    });

    test('with the setting off a waiter has no Cobrar', async ({ page }) => {
      test.setTimeout(180_000);
      await withLocationLock(async () => {
        const url = await locationUrl(page);
        await setCollect(page, url, false);
        const own = await floorWithCheck(page);
        await table(page, own).click();
        await expect(page.getByRole('button', { name: /^Cobrar/ })).toHaveCount(0);
      });
    });
  });
}
