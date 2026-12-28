import { randomUUID } from 'node:crypto';
import { type BrowserContext, expect, type Page, test } from './base';
import { leaveOrder, openOrder, orderOpened } from './helpers';
import { add, makeDish, tablet, tile, unique } from './two-tablets';

/**
 * TM-1935 (waiter loop r80): the order says who rang each round, by first name. Two waiters on
 * one table: Beto's Enviar sends Ana's unsent dish with his own, so one round holds both people's
 * dishes and each dish says whose it is. Own table, devices and dishes in the shared mock.
 */

const opened: BrowserContext[] = [];
const ownTable = () => ({ id: randomUUID(), label: `Q${Math.random().toString(36).slice(2, 7)}` });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const heads = (page: Page) => ticket(page).getByTestId('round-head');

const SCREENS = [
  { name: 'tablet', size: { width: 1024, height: 768 } },
  { name: 'phone', size: { width: 390, height: 844 } },
] as const;

test.describe('who rang each round (TM-1935)', () => {
  test.setTimeout(180_000);
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
  });

  for (const screen of SCREENS) {
    test(`each round and each shared dish names its waiter, on a ${screen.name}`, async ({
      page,
      browser,
      baseURL,
    }) => {
      const own = ownTable();
      const [flan, cerveza, taco] = [unique('Flan'), unique('Cerveza'), unique('Taco')];
      for (const dish of [flan, cerveza, taco]) await makeDish(page, dish, 5000);
      const ana = await tablet(browser, baseURL, own, opened);
      const beto = await tablet(browser, baseURL, own, opened, { name: 'Beto', pin: '2222' });
      for (const each of [ana, beto]) await each.setViewportSize(screen.size);

      // Ana adds the flan and leaves it unsent; Beto's tablet pulls it.
      await tile(ana, own.label).click();
      await add(ana, flan);
      // Both hide the folio: the dish is on the order when its line (a phone: its bar) shows.
      if (screen.name === 'tablet') await expect(ticket(ana).locator('.pos-tline')).toHaveCount(1);
      else await expect(ana.getByRole('button', { name: /^Ver pedido/ })).toBeVisible();
      await leaveOrder(ana);
      await expect(tile(beto, own.label)).toContainText('$50.00', { timeout: 60_000 });

      // Beto adds the beer and taps Enviar: one round with both of them.
      await tile(beto, own.label).click();
      await orderOpened(beto);
      await add(beto, cerveza);
      await openOrder(beto);
      await ticket(beto).getByRole('button', { name: 'Enviar (2)' }).click();
      await expect(ticket(beto).locator('.pos-tline.is-sent')).toHaveCount(2);

      // Ana sends a second round of her own.
      await tile(ana, own.label).click();
      await orderOpened(ana);
      await add(ana, taco);
      await openOrder(ana);
      await expect(ticket(ana).locator('.pos-tline.is-sent')).toHaveCount(2, { timeout: 60_000 });
      await ticket(ana).getByRole('button', { name: 'Enviar (1)' }).click();
      await expect(ticket(ana).locator('.pos-tline.is-sent')).toHaveCount(3);

      for (const tabletOf of [ana, beto]) {
        // A phone closes its sheet after Enviar: open it again to read the lines.
        if (!(await ticket(tabletOf).locator('.pos-tline').first().isVisible())) {
          await openOrder(tabletOf);
        }
        await expect(ticket(tabletOf).locator('.pos-tline.is-sent')).toHaveCount(3, {
          timeout: 60_000,
        });
        const rounds = heads(tabletOf);
        await expect(rounds).toHaveCount(2);
        await expect(rounds.nth(0)).toContainText(/Ronda de \d\d:\d\d · Ana y Beto · 2 artículos/);
        await expect(rounds.nth(1)).toContainText(/Ronda de \d\d:\d\d · Ana · 1 artículo/);
        const line = (dish: string) =>
          ticket(tabletOf).locator('.pos-tline.is-sent', { hasText: dish });
        await expect(line(flan)).toContainText(/Enviado \d\d:\d\d · Ana/);
        await expect(line(cerveza)).toContainText(/Enviado \d\d:\d\d · Beto/);
        // The name is in view, on a phone too (its sheet hides the plain "Enviado" mark).
        const who = line(cerveza).getByTestId('line-who');
        await expect.poll(async () => (await who.boundingBox())?.width ?? 0).toBeGreaterThan(40);
        // A round of one person puts no name under its dish.
        await expect(line(taco)).not.toContainText(/Enviado \d\d:\d\d · /);
      }
    });
  }
});
