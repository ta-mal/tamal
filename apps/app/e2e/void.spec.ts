import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from './base';
import {
  backToTable,
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  pairByLink,
  tapDish,
  typePin,
} from './helpers';
import { listOrderIds } from './server-orders';
import { voidedRows } from './ticket-helpers';

/**
 * Voiding a dish the kitchen already has (#168), against the mock API: a waiter asks, a manager
 * types their PIN, picks why and whether it was made. The mock is shared and never reset, so
 * every test makes its own dish, sells on a table of its own (`giveOwnTable`, #775) and, unless
 * it checks the push, keeps what it sells on its own tablet (`keepSalesOnTablet`).
 */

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
    const w = window as unknown as { tamalPrinter: unknown; jobs: string[] };
    w.jobs = [];
    w.tamalPrinter = {
      print: (job: { ticket: { blocks: unknown } }) => {
        w.jobs.push(JSON.stringify(job.ticket.blocks));
        return Promise.resolve({ ok: true });
      },
    };
  });
}

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Anular / });

/** A sent dish on a table of this test's own, as Ana the waiter. */
async function sentDish(
  page: Page,
  push = false,
  who: { name: string; pin: string } = { name: 'Ana', pin: '3333' },
): Promise<string> {
  const tableLabel = await giveOwnTable(page);
  const name = await makeDish(page);
  await plugPrinter(page);
  if (!push) await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${tableLabel}$`) }),
    })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${tableLabel}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
  await backToTable(page);
  // TODO: #774 this wait and the void's PIN check pass 5 s under heavy load
  await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
  return name;
}

async function fillChoices(page: Page, reason: string, prepared: string): Promise<void> {
  await sheet(page).getByRole('radio', { name: reason }).click();
  await sheet(page).getByRole('radio', { name: prepared }).click();
}

const tableButton = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${label}$`) }),
  });
const cancelSheet = (page: Page) => page.getByRole('dialog', { name: /^Cancelar la cuenta / });

/** An order with one dish on a table of this test's own; `send` also sends it to the kitchen. */
async function ownOrder(page: Page, send: boolean): Promise<{ name: string; table: string }> {
  const table = await giveOwnTable(page);
  const name = await makeDish(page);
  await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await tableButton(page, table).click();
  await expect(page.getByRole('heading', { name: `Mesa ${table}` })).toBeVisible();
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
  await expect(ticket(page).getByRole('button', { name: `Quitar ${name}` })).toBeVisible();
  if (send) {
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await backToTable(page);
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
  }
  return { name, table };
}

test.describe('cancelling a whole order (#168)', () => {
  test('an order nothing was sent for is cancelled with one confirmation and no PIN', async ({
    page,
  }) => {
    const { table } = await ownOrder(page, false);
    await page.getByRole('button', { name: 'Cancelar cuenta' }).click();
    await expect(cancelSheet(page)).toContainText('Se cancela sin PIN');
    await expect(cancelSheet(page).locator('.pin-key')).toHaveCount(0);
    await cancelSheet(page).getByRole('button', { name: 'Sí, cancelar la cuenta' }).click();
    await expect(cancelSheet(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: `Mesa ${table}` })).toHaveCount(0);
    // The table is free again.
    await tableButton(page, table).click();
    await expect(page.getByRole('heading', { name: `Mesa ${table}` })).toBeVisible();
    await expect(page.getByText('El pedido está vacío')).toBeVisible();
  });

  test('an order the kitchen has needs a reason and a manager PIN, and a wrong PIN cancels nothing', async ({
    page,
  }) => {
    const { table } = await ownOrder(page, true);
    await page.getByRole('button', { name: 'Cancelar cuenta' }).click();
    await expect(cancelSheet(page).locator('.pin-key').first()).toBeDisabled();
    await cancelSheet(page).getByRole('radio', { name: 'Se acabó' }).click();
    // "Was it made" is asked once for the whole check (#1036); the pad waits for the answer.
    await cancelSheet(page).getByRole('radio', { name: 'Marisol' }).click();
    await expect(cancelSheet(page).locator('.pin-key').first()).toBeDisabled();
    await cancelSheet(page).getByRole('radio', { name: 'No se prepararon' }).click();
    await typePin(page, '9999');
    await expect(cancelSheet(page)).toContainText('PIN incorrecto');
    await typePin(page, '1111');
    await expect(cancelSheet(page)).toHaveCount(0);
    // The station that had the dish got a cancellation ticket (printed just after the save).
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { jobs: string[] }).jobs.at(-1) ?? ''))
      .toContain('CANCELACIÓN');
    await expect(page.getByRole('heading', { name: `Mesa ${table}` })).toHaveCount(0);
  });
});

/** Counts every tap that lands in the open sheet from now on (a digit of the pad is a tap). */
async function countSheetTaps(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const w = window as unknown as { sheetTaps: number };
    w.sheetTaps = 0;
    document.addEventListener(
      'click',
      (event) => {
        if ((event.target as Element).closest('dialog[open]') !== null) w.sheetTaps += 1;
      },
      true,
    );
  });
  return () => page.evaluate(() => (window as unknown as { sheetTaps: number }).sheetTaps);
}

/**
 * This tablet's copy of the staff list gains a second manager, Elena, whose PIN is none a test
 * types (a copy of Marisol's with another hash) and has `digits` digits.
 */
async function withSecondApprover(page: Page, digits: number): Promise<void> {
  await page.addInitScript((size: number) => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (new URL(url, window.location.href).pathname !== '/v1/pos/snapshot') return response;
      const body = (await response.json()) as {
        staff: {
          id: string;
          display_name: string;
          pin: { hash_b64: string; digits: number } | null;
        }[];
      };
      const marisol = body.staff.find((p) => p.display_name === 'Marisol');
      if (marisol?.pin == null) return new Response(JSON.stringify(body), response);
      const hash = marisol.pin.hash_b64;
      body.staff.push({
        ...marisol,
        id: '0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d',
        display_name: 'Elena',
        pin: {
          ...marisol.pin,
          digits: size,
          hash_b64: `${hash.startsWith('A') ? 'B' : 'A'}${hash.slice(1)}`,
        },
      });
      return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }, digits);
}

test.describe('voiding with two managers on file (#1216)', () => {
  test('PINs of one length: nobody is picked, the PIN names the manager, a wrong one says so', async ({
    page,
  }) => {
    await withSecondApprover(page, 4);
    const name = await sentDish(page);
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    await expect(sheet(page).getByRole('radio', { name: 'Elena' })).toHaveCount(0);
    // Not "Se acabó": that one also offers "Y marcar agotado" (TM-2330, anular-agotar.spec.ts).
    await fillChoices(page, 'Se capturó mal', 'No, no se preparó');
    await expect(sheet(page)).toContainText('Pide a un gerente que escriba su PIN para anular.');
    await typePin(page, '9999');
    await expect(sheet(page)).toContainText('PIN incorrecto. Te quedan 4 intentos.');
    await expect(ticket(page).getByTestId('voided-toggle')).toHaveCount(0);
    await typePin(page, '1111');
    await expect(sheet(page)).toHaveCount(0);
    await expect(await voidedRows(page)).toContainText('Anuló Ana · Autorizó Marisol');
  });

  test('PINs of different lengths keep the picker, and the pad waits for a name', async ({
    page,
  }) => {
    await withSecondApprover(page, 6);
    const name = await sentDish(page);
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    await fillChoices(page, 'Se acabó', 'No, no se preparó');
    await expect(sheet(page).locator('.pin-key').first()).toBeDisabled();
    await sheet(page).getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(await voidedRows(page)).toContainText('Autorizó Marisol');
  });
});

test("when the tablet refuses a person's own void, the PIN pad opens with the answers kept", async ({
  page,
}) => {
  // The server's word says Ana may void; the staff list this tablet holds says she may not
  // (a role changed minutes ago): the sheet must not dead-end.
  await page.route('**/v1/me', async (route) => {
    const answered = await route.fetch();
    const me = (await answered.json()) as { permissions: string[] };
    await route.fulfill({
      response: answered,
      json: { ...me, permissions: [...me.permissions, 'pos.void'] },
    });
  });
  const name = await sentDish(page);
  await ticket(page)
    .getByRole('button', { name: `Anular ${name}` })
    .click();
  await expect(sheet(page).locator('.pin-key')).toHaveCount(0);
  // Not "Se acabó": with "Y marcar agotado" on it asks the PIN at once (TM-2330).
  await fillChoices(page, 'Se capturó mal', 'No, no se preparó');
  await expect(sheet(page)).toContainText('Esta tablet no te deja anular solo.');
  await expect(sheet(page).getByRole('radio', { name: 'No, no se preparó' })).toBeChecked();
  await expect(sheet(page).locator('.pin-key').first()).toBeEnabled();
  await typePin(page, '1111');
  await expect(sheet(page)).toHaveCount(0);
  await expect(await voidedRows(page)).toContainText('Anuló Ana · Autorizó Marisol');
});

test.describe('voiding in the fewest taps (#1216)', () => {
  test('with one manager on file there is nobody to pick: two answers, then only the PIN', async ({
    page,
  }) => {
    const name = await sentDish(page);
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    const taps = await countSheetTaps(page);
    await expect(sheet(page).getByText('Gerente que autoriza')).toHaveCount(0);
    await expect(sheet(page).getByRole('radio', { name: 'Marisol' })).toHaveCount(0);
    // Not "Se acabó", whose "Y marcar agotado" has its own spec (TM-2330).
    await sheet(page).getByRole('radio', { name: 'Se capturó mal' }).click();
    await expect(sheet(page).locator('.pin-key').first()).toBeDisabled();
    await sheet(page).getByRole('radio', { name: 'No, no se preparó' }).click();
    await expect(sheet(page).locator('.pin-key').first()).toBeEnabled();
    await expect(sheet(page)).toContainText('Pide a un gerente que escriba su PIN para anular.');
    await expect(sheet(page)).not.toContainText('Marisol');
    await typePin(page, '1111');
    await expect(sheet(page)).toHaveCount(0);
    // Two answers and four digits: the line and Anular before them make it 4 taps + the PIN.
    expect(await taps()).toBe(6);
    await expect(await voidedRows(page)).toContainText('Anuló Ana · Autorizó Marisol');
  });

  test('a person who may void answers two questions and it is done: no PIN, only their own name', async ({
    page,
  }) => {
    const name = await sentDish(page, false, { name: 'Marisol', pin: '1111' });
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    const taps = await countSheetTaps(page);
    await expect(sheet(page).locator('.pin-key')).toHaveCount(0);
    await sheet(page).getByRole('radio', { name: 'Se capturó mal' }).click();
    await expect(sheet(page)).toBeVisible();
    await sheet(page).getByRole('radio', { name: 'No, no se preparó' }).click();
    await expect(sheet(page)).toHaveCount(0);
    expect(await taps()).toBe(2);
    const voided = await voidedRows(page);
    await expect(voided).toContainText('Anuló Marisol');
    await expect(voided).not.toContainText('Autorizó');
    await expect(page.getByTestId('order-total')).toHaveText('$0.00');
  });

  test('a void by a person who may void reaches the server named, unflagged and with no proof', async ({
    page,
  }) => {
    const name = await sentDish(page, true, { name: 'Marisol', pin: '1111' });
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    await sheet(page).getByRole('radio', { name: 'Se acabó' }).click();
    // TM-2330: "Y marcar agotado" would ask her PIN (D4); off, the void is hers alone, no PIN.
    await sheet(page).getByRole('button', { name: 'Y marcar agotado' }).click();
    await sheet(page).getByRole('radio', { name: 'Sí, ya se preparó (merma)' }).click();
    await expect(await voidedRows(page)).toBeVisible();
    await expect
      .poll(
        async () => {
          for (const id of await listOrderIds(page.request, OWNER, 'status=open')) {
            const answer = await page.request.get(`/v1/orders/${id}`, { headers: OWNER });
            const body = (await answer.json()) as {
              flags?: string[];
              lines?: {
                name: string;
                void?: {
                  by?: string | null;
                  authorized_by?: string | null;
                  authorization_proof?: string | null;
                  was_prepared: boolean;
                } | null;
              }[];
            };
            const line = (body.lines ?? []).find((l) => l.name === name);
            if (line?.void != null) {
              return {
                waste: line.void.was_prepared,
                named: line.void.by != null,
                authorizedBy: line.void.authorized_by ?? null,
                proof: line.void.authorization_proof ?? null,
                // The test's own dish is no longer on the menu when the push lands.
                held: (body.flags ?? []).filter((f) => f !== 'unknown_menu_item'),
              };
            }
          }
          return null;
        },
        { timeout: 30_000 },
      )
      .toEqual({ waste: true, named: true, authorizedBy: null, proof: null, held: [] });
  });
});

test.describe('voids with a manager PIN (#168)', () => {
  test('the note typed on a void shows under its trail', async ({ page }) => {
    const name = await sentDish(page);
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    await sheet(page).getByLabel('Nota (opcional)').fill('Lo pidió sin cebolla');
    await fillChoices(page, 'Se capturó mal', 'No, no se preparó');
    await typePin(page, '1111');
    await expect(await voidedRows(page)).toContainText('Nota: Lo pidió sin cebolla');
  });

  test('a sent dish is voided with a manager PIN, stays crossed out and the total drops', async ({
    page,
  }) => {
    const name = await sentDish(page);
    await expect(page.getByTestId('order-total')).toHaveText('$40.00');
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    await expect(sheet(page)).toBeVisible();
    await fillChoices(page, 'Se capturó mal', 'Sí, ya se preparó (merma)');
    await typePin(page, '1111');

    await expect(sheet(page)).toHaveCount(0);
    const voided = await voidedRows(page);
    await expect(voided).toContainText(name);
    await expect(voided).toContainText('Anuló Ana · Autorizó Marisol');
    await expect(voided).toContainText('Se capturó mal · Ya estaba preparado (merma)');
    // The dish's name has the row's width, not a strip with the price in its middle (#1216).
    const nameBox = await voided.locator('.pos-tline-name').boundingBox();
    expect(nameBox?.width ?? 0).toBeGreaterThan(110);
    await expect(page.getByTestId('order-total')).toHaveText('$0.00');
    await expect(ticket(page).getByRole('button', { name: `Anular ${name}` })).toHaveCount(0);
  });

  test('a wrong PIN voids nothing, says so, and the pad waits for the three choices', async ({
    page,
  }) => {
    const name = await sentDish(page);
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
    await expect(ticket(page).getByTestId('voided-toggle')).toHaveCount(0);
    // The right one still goes through.
    await typePin(page, '1111');
    await expect(await voidedRows(page)).toContainText('No se preparó');
    // The station got a cancellation ticket, and can print a copy.
    // The ticket prints just after the save, so the page can show the void a moment before.
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { jobs: string[] }).jobs.at(-1) ?? ''))
      .toContain('CANCELACIÓN');
    const count = await page.evaluate(() => (window as unknown as { jobs: string[] }).jobs.length);
    // One "Reimprimir" button opens the copies when there are several (#1430).
    // Only the cancellation's copy here (the test's one station got no kitchen ticket to copy
    // back): a lone copy is a plain button, so no menu is opened.
    await expect(ticket(page).getByTestId('reprint-menu')).toHaveCount(0);
    await ticket(page).getByTestId('reprint-void').click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { jobs: string[] }).jobs.length))
      .toBe(count + 1);
  });

  test('a dish nobody sent is only taken off: no Anular button', async ({ page }) => {
    const own = await giveOwnTable(page);
    const name = await makeDish(page);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await page
      .locator('.pos-table', {
        has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${own}$`) }),
      })
      .click();
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
    await tapDish(menu.getByRole('button', { name: new RegExp(name) }));
    await expect(ticket(page).getByRole('button', { name: `Quitar ${name}` })).toBeVisible();
    await expect(ticket(page).getByRole('button', { name: /^Anular/ })).toHaveCount(0);
  });

  test('the void sheet has no accessibility violations', async ({ page }) => {
    const name = await sentDish(page);
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    await fillChoices(page, 'Se acabó', 'No, no se preparó');
    const result = await new AxeBuilder({ page }).analyze();
    expect(result.violations).toEqual([]);
  });

  test('the void reaches the server with the manager and a proof, flagged as waste', async ({
    page,
  }) => {
    const name = await sentDish(page, true);
    await ticket(page)
      .getByRole('button', { name: `Anular ${name}` })
      .click();
    await fillChoices(page, 'Problema de calidad', 'Sí, ya se preparó (merma)');
    await typePin(page, '1111');
    await expect(await voidedRows(page)).toBeVisible();

    // The sync engine pushes at its next cycle (every 5 s).
    await expect
      .poll(
        async () => {
          for (const id of await listOrderIds(page.request, OWNER, 'status=open')) {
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
