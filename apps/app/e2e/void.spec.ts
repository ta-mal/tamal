import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { enter, keepSalesOnTablet, pairByLink, typePin } from './helpers';

/**
 * Voiding a dish the kitchen already has (#168), against the mock API: a waiter asks, a manager
 * types their PIN, picks why and whether it was made. The mock is shared and never reset, so
 * every test makes its own dish, uses a Salón table no other spec sells on (5, or 1 and 2 for
 * the one test that lets the order reach the server) and, unless it checks the push, keeps what
 * it sells on its own tablet (`keepSalesOnTablet`).
 */

// TODO: #775 a table of its own per test (close.spec sells on table 5 too)
const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function makeDish(page: Page): Promise<string> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (kitchen === undefined || category === undefined) throw new Error('The demo has no Cocina.');
  const name = unique('Taco');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 4000, station_id: kitchen.id },
  });
  expect(made.ok()).toBe(true);
  return name;
}

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Anular / });

/** A sent dish on a table of this test's own, as Ana the waiter. */
async function sentDish(page: Page, tableLabel: string, push = false): Promise<string> {
  const name = await makeDish(page);
  await plugPrinter(page);
  if (!push) await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${tableLabel}$`) }),
    })
    .click();
  await page.getByRole('button', { name: 'Abrir pedido' }).click();
  await expect(page.getByRole('heading', { name: `Mesa ${tableLabel}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await menu.getByRole('button', { name: new RegExp(name) }).click();
  await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
  // TODO: #774 this wait and the void's PIN check pass 5 s under heavy load
  await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
  return name;
}

async function fillChoices(page: Page, reason: string, prepared: string): Promise<void> {
  await sheet(page).getByRole('radio', { name: reason }).click();
  await sheet(page).getByRole('radio', { name: prepared }).click();
  await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
}

test.describe('voids with a manager PIN (#168)', () => {
  test('a sent dish is voided with a manager PIN, stays crossed out and the total drops', async ({
    page,
  }) => {
    const name = await sentDish(page, '5');
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    await expect(sheet(page)).toBeVisible();
    await fillChoices(page, 'Se capturó mal', 'Sí, ya se preparó (merma)');
    await typePin(page, '1111');

    await expect(sheet(page)).toHaveCount(0);
    const voided = ticket(page).locator('.is-voided');
    await expect(voided).toContainText(name);
    await expect(voided).toContainText('Anuló Ana · Autorizó Marisol');
    await expect(voided).toContainText('Se capturó mal · Ya estaba preparado (merma)');
    await expect(page.getByTestId('order-total')).toHaveText('$0.00');
    await expect(ticket(page).getByRole('button', { name: `Anular ${name}` })).toHaveCount(0);
  });

  test('a wrong PIN voids nothing, says so, and the pad waits for the three choices', async ({
    page,
  }) => {
    const name = await sentDish(page, '5');
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    // Nothing chosen yet: the keys do nothing.
    await expect(sheet(page).locator('.pin-key').first()).toBeDisabled();
    await expect(sheet(page)).toContainText('Elige el motivo');
    await fillChoices(page, 'Se acabó', 'No, no se preparó');
    await typePin(page, '9999');
    await expect(sheet(page)).toContainText('PIN incorrecto. Te quedan 4 intentos.');
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await expect(ticket(page).locator('.is-voided')).toHaveCount(0);
    // The right one still goes through.
    await typePin(page, '1111');
    await expect(ticket(page).locator('.is-voided')).toContainText('No se preparó');
  });

  test('a dish nobody sent is only taken off: no Anular button', async ({ page }) => {
    const name = await makeDish(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await page
      .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: /\s5$/ }) })
      .click();
    await page.getByRole('button', { name: 'Abrir pedido' }).click();
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await menu.getByRole('button', { name: new RegExp(name) }).click();
    await expect(ticket(page).getByRole('button', { name: `Quitar ${name}` })).toBeVisible();
    await expect(ticket(page).getByRole('button', { name: /^Anular/ })).toHaveCount(0);
  });

  test('the void sheet has no accessibility violations', async ({ page }) => {
    const name = await sentDish(page, '5');
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    await fillChoices(page, 'Se acabó', 'No, no se preparó');
    const result = await new AxeBuilder({ page }).analyze();
    expect(result.violations).toEqual([]);
  });

  test('the void reaches the server with the manager and a proof, flagged as waste', async ({
    page,
  }, info) => {
    const name = await sentDish(page, info.project.name === 'firefox' ? '2' : '1', true);
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    await fillChoices(page, 'Problema de calidad', 'Sí, ya se preparó (merma)');
    await typePin(page, '1111');
    await expect(ticket(page).locator('.is-voided')).toBeVisible();

    // The sync engine pushes at its next cycle (every 5 s).
    await expect
      .poll(
        async () => {
          const list = await page.request.get('/v1/orders?status=open&limit=200', {
            headers: OWNER,
          });
          const { items } = (await list.json()) as { items: { id: string }[] };
          for (const { id } of items) {
            const answer = await page.request.get(`/v1/orders/${id}`, { headers: OWNER });
            const body = (await answer.json()) as {
              lines?: {
                name: string;
                void?: {
                  authorized_by?: string | null;
                  authorization_proof?: string | null;
                  was_prepared: boolean;
                  reason_code: string;
                } | null;
              }[];
            };
            const line = (body.lines ?? []).find((l) => l.name === name);
            if (line?.void != null) {
              return {
                waste: line.void.was_prepared,
                reason: line.void.reason_code,
                allowed: line.void.authorized_by != null,
                proofLength: line.void.authorization_proof?.length,
              };
            }
          }
          return null;
        },
        { timeout: 30_000 },
      )
      .toEqual({ waste: true, reason: 'quality', allowed: true, proofLength: 44 });
  });
});
