import AxeBuilder from '@axe-core/playwright';
import { expect as baseExpect, type Page, test } from '@playwright/test';
import { backToTable, enter, giveOwnTable, keepSalesOnTablet, pairByLink } from './helpers';

/**
 * "Enviar" (#166), against the mock API: the lines nobody sent go to their stations, one ticket
 * per station through the print driver the native shell will plug in, and only a ticket that
 * came out marks its lines sent. The mock is shared and never reset, so every test makes its
 * own dishes (names no other test uses), and what it sells stays on its tablet
 * (`keepSalesOnTablet`).
 */

/**
 * Every wait in this file allows 30 s, not the 5 s default. Sending and copying a ticket run in
 * the tablet's one-at-a-time command chain and its local database; on a loaded CI runner (main's
 * Firefox job, #1170) a copy was still in flight at 5 s, with its buttons disabled. Probably
 * slowness, not a stuck app: the test fails at 30 s if the note never comes.
 */
const expect = baseExpect.configure({ timeout: 30_000 });

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

interface Setup {
  table: string;
  cocina: string;
  barra: string;
  taco: string;
  agua: string;
}

async function post(page: Page, path: string, data: unknown): Promise<{ id: string }> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
  return (await answer.json()) as { id: string };
}

/** Two dishes of this test's own, one for each of the demo's stations (Cocina and Barra). */
async function makeSetup(page: Page): Promise<Setup> {
  // The mock keeps no floor or station writes (it answers with the demo's), so the test uses the
  // demo's two stations and a table of its own (`giveOwnTable`, #775); what a test sells never
  // leaves its own tablet.
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const bar = list.find((s) => s.name === 'Barra');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (kitchen === undefined || bar === undefined || category === undefined) {
    throw new Error('The demo has no Cocina and Barra stations.');
  }
  const names = {
    table: await giveOwnTable(page),
    cocina: 'Cocina',
    barra: 'Barra',
    taco: unique('Taco'),
    agua: unique('Agua'),
  };
  const dish = (name: string, price: number, station_id: string) =>
    post(page, '/menu/items', { name, category_id: category.id, price, station_id });
  await dish(names.taco, 4000, kitchen.id);
  await dish(names.agua, 3500, bar.id);
  return names;
}

/** What the native shell does: a driver that records every ticket, and can be unplugged. */
async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      printed: string[];
      printerDown: string | null;
      printerReason: string;
      timeoutFor: string | null;
      tamalPrinter: unknown;
    };
    w.printed = [];
    w.printerDown = null;
    w.printerReason = 'offline';
    w.timeoutFor = null;
    w.tamalPrinter = {
      print: (job: { stationName: string; ticket: { title: string } }) => {
        // One station may time out while another is simply down.
        if (w.timeoutFor !== null && job.stationName.startsWith(w.timeoutFor)) {
          return Promise.resolve({ ok: false, reason: 'timeout' });
        }
        if (w.printerDown !== null && job.stationName.startsWith(w.printerDown)) {
          return Promise.resolve({ ok: false, reason: w.printerReason });
        }
        w.printed.push(`${job.stationName}|${job.ticket.title}`);
        return Promise.resolve({ ok: true });
      },
    };
  });
}

const printed = (page: Page) =>
  page.evaluate(() => (window as unknown as { printed: string[] }).printed);

async function startOrder(page: Page, setup: Setup, withPrinter = true): Promise<void> {
  if (withPrinter) await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', {
      has: page.locator('.pos-table-label', { hasText: new RegExp(`\\s${setup.table}$`) }),
    })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${setup.table}` })).toBeVisible();
}

async function tap(page: Page, name: string): Promise<void> {
  const menu = page.getByRole('region', { name: 'Menú', exact: true });
  await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await menu.getByRole('button', { name: new RegExp(name) }).click();
}

const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });

test.describe('send to kitchen and bar (#166)', () => {
  // The waits above can take 30 s each; the default 30 s for a whole test would cut them short.
  test.describe.configure({ timeout: 90_000 });

  test('food and drinks print two tickets, and a second send prints only what is new', async ({
    page,
  }) => {
    const setup = await makeSetup(page);
    await startOrder(page, setup);
    await tap(page, setup.taco);
    await tap(page, setup.agua);
    await ticket(page).getByRole('button', { name: 'Enviar (2)' }).click();

    // Back on Mesas, with the toast and a way back to the table (design 5.3).
    await expect(page.getByTestId('sent-toast')).toContainText(
      `Mesa ${setup.table}: enviado a ${setup.cocina} y ${setup.barra}`,
    );
    await expect(ticket(page)).toHaveCount(0);
    const first = await printed(page);
    expect(first.map((p) => p.split('|')[0]).sort()).toEqual([setup.barra, setup.cocina].sort());
    await backToTable(page);
    await expect(ticket(page).getByText(/^Enviado \d\d:\d\d$/)).toHaveCount(2);
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
    await expect(ticket(page).getByRole('button', { name: /^Enviar/ })).toHaveCount(0);

    // A new dish: the button counts only it, and only its station prints again.
    await tap(page, setup.agua);
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await backToTable(page);
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
    const all = await printed(page);
    expect(all).toHaveLength(3);
    expect(all[2]?.startsWith(setup.barra)).toBe(true);
    // A second water is a line of its own: the first one was already with the bar.
    await expect(ticket(page).getByText(/^Enviado \d\d:\d\d$/)).toHaveCount(3);
  });

  // ERMO decided 2026-12-19 (#1130): service never stops because of a printer.
  test('a printer that does not answer still sends, says no ticket came out, and can print a copy', async ({
    page,
  }) => {
    const setup = await makeSetup(page);
    await startOrder(page, setup);
    await tap(page, setup.agua);
    await page.evaluate((name) => {
      (window as unknown as { printerDown: string }).printerDown = name.split(' ')[0] ?? '';
    }, setup.barra);
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();

    const alert = ticket(page).getByRole('alert');
    await expect(alert).toContainText(`No se imprimió la comanda de ${setup.barra}`);
    await expect(alert).toContainText('la impresora no responde');
    await expect(alert).toContainText('avísale a cocina a mano');
    // The line counts as sent: it shows "Enviado" and there is nothing left to send.
    await expect(ticket(page).getByText(/^Enviado \d\d:\d\d$/)).toHaveCount(1);
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
    expect(await printed(page)).toEqual([]);

    // Plugged back in: the copy button prints it (the retry).
    await page.evaluate(() => {
      (window as unknown as { printerDown: null }).printerDown = null;
    });
    await ticket(page).getByRole('button', { name: 'Reimprimir comanda' }).click();
    await expect(ticket(page).getByRole('status')).toContainText(
      `Copia de la comanda de ${setup.barra} impresa.`,
    );
    expect(await printed(page)).toHaveLength(1);
  });

  test('a sent ticket can be copied: one tap per station, marked as a copy, nothing sent twice', async ({
    page,
  }) => {
    const setup = await makeSetup(page);
    await startOrder(page, setup);
    await tap(page, setup.taco);
    await tap(page, setup.agua);
    // Nothing was sent yet: there is no ticket to copy.
    await expect(ticket(page).getByTestId('reprint-kitchen')).toHaveCount(0);
    await ticket(page).getByRole('button', { name: 'Enviar (2)' }).click();
    await backToTable(page);
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();

    const copy = ticket(page).getByRole('button', { name: `Reimprimir comanda · ${setup.cocina}` });
    await copy.click();
    await expect(ticket(page).getByRole('status')).toContainText(
      `Copia de la comanda de ${setup.cocina} impresa.`,
    );
    const all = await printed(page);
    expect(all).toHaveLength(3);
    expect(all[2]?.startsWith(setup.cocina)).toBe(true);
    await expect(ticket(page).getByText(/^Enviado \d\d:\d\d$/)).toHaveCount(2);

    // A printer that does not answer is said, and the order stays as it was.
    await page.evaluate((name) => {
      (window as unknown as { printerDown: string }).printerDown = name;
    }, setup.barra);
    await ticket(page)
      .getByRole('button', { name: `Reimprimir comanda · ${setup.barra}` })
      .click();
    await expect(ticket(page).getByRole('alert')).toContainText(
      `No salió la copia de la comanda de ${setup.barra}`,
    );
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
  });

  // ERMO decided 2026-12-19 (#1130): a tablet with no printer still sends; the banner says so.
  test('a tablet with no printer still sends, and the banner says no ticket came out', async ({
    page,
  }) => {
    const setup = await makeSetup(page);
    await startOrder(page, setup, false);
    await tap(page, setup.taco);
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await expect(ticket(page).getByRole('alert')).toContainText(
      `No se imprimió la comanda de ${setup.cocina}`,
    );
    await expect(ticket(page).getByRole('alert')).toContainText(
      'esta tablet no tiene una impresora conectada',
    );
    await expect(ticket(page).getByText(/^Enviado \d\d:\d\d$/)).toHaveCount(1);
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
  });

  test('the sent state has no accessibility violations', async ({ page }) => {
    const setup = await makeSetup(page);
    await startOrder(page, setup);
    await tap(page, setup.taco);
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await backToTable(page);
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
    const result = await new AxeBuilder({ page }).analyze();
    expect(result.violations).toEqual([]);
  });

  test('send only some: a held dish stays unsent, and Mesas says so (#1038)', async ({ page }) => {
    const setup = await makeSetup(page);
    await startOrder(page, setup);
    await tap(page, setup.taco);
    await tap(page, setup.agua);
    const hold = ticket(page).getByRole('checkbox', { name: `No enviar ${setup.agua} todavía` });
    await hold.click();
    await expect(
      ticket(page).getByRole('button', { name: 'Enviar 1 · 1 se quedan' }),
    ).toBeVisible();
    await ticket(page).getByRole('button', { name: 'Enviar 1 · 1 se quedan' }).click();

    await expect(page.getByTestId('sent-toast')).toContainText(`enviado a ${setup.cocina}`);
    await expect.poll(() => printed(page)).toHaveLength(1);
    await backToTable(page);
    // The held dish is still to send; the sent one is marked.
    await expect(ticket(page).getByText(/^Enviado \d\d:\d\d$/)).toHaveCount(1);
    await expect(ticket(page).getByRole('button', { name: 'Enviar (1)' })).toBeVisible();
  });

  test('leaving with dishes unsent asks once: Enviar sends, Dejar sin enviar leaves (#1038)', async ({
    page,
  }) => {
    const setup = await makeSetup(page);
    await startOrder(page, setup);
    await tap(page, setup.taco);
    // The dish must be on the ticket before leaving: on a slow runner Back was clicked before the
    // line was saved, so there was nothing unsent to ask about.
    await expect(ticket(page).getByRole('button', { name: 'Enviar (1)' })).toBeVisible();
    await page.getByRole('button', { name: 'Volver a las mesas' }).click();
    const ask = page.getByTestId('leave-unsent');
    await expect(ask).toBeVisible();
    await expect(page.getByRole('dialog')).toContainText('Hay 1 platillo sin enviar');
    await ask.getByRole('button', { name: 'Enviar', exact: true }).click();
    await expect(page.getByTestId('sent-toast')).toContainText(`enviado a ${setup.cocina}`);
    expect(await printed(page)).toHaveLength(1);
  });

  test('a ticket that may have come out asks "¿Salió la comanda?" (#1038)', async ({ page }) => {
    const setup = await makeSetup(page);
    await startOrder(page, setup);
    await tap(page, setup.taco);
    await page.evaluate((name) => {
      const w = window as unknown as { printerDown: string; printerReason: string };
      w.printerDown = name;
      w.printerReason = 'timeout';
    }, setup.cocina);
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    const ask = page.getByTestId('print-unsure');
    await expect(page.getByRole('dialog')).toContainText(
      `¿Salió la comanda de ${setup.cocina}? No sabemos si se imprimió.`,
    );

    // A copy that does not come out either: asked again, still unsent.
    await ask.getByRole('button', { name: 'Reimprimir' }).click();
    await expect(ask).toBeVisible();
    // Wait for that copy to finish (the buttons are off while it prints).
    await expect(ask.getByRole('button', { name: 'Reimprimir' })).toBeEnabled();
    // The printer is back: the copy comes out and the lines are marked sent.
    await page.evaluate(() => {
      (window as unknown as { printerDown: null }).printerDown = null;
    });
    await ask.getByRole('button', { name: 'Reimprimir' }).click();
    await expect(page.getByTestId('sent-toast')).toContainText(`enviado a ${setup.cocina}`);
    await expect.poll(() => printed(page)).toHaveLength(1);
    await backToTable(page);
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
  });

  test('"Sí, salió" marks the lines sent without printing again (#1038)', async ({ page }) => {
    const setup = await makeSetup(page);
    await startOrder(page, setup);
    await tap(page, setup.taco);
    await page.evaluate((name) => {
      const w = window as unknown as { printerDown: string; printerReason: string };
      w.printerDown = name;
      w.printerReason = 'timeout';
    }, setup.cocina);
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await page.getByTestId('print-unsure').getByRole('button', { name: 'Sí, salió' }).click();
    await expect(page.getByTestId('sent-toast')).toContainText(`enviado a ${setup.cocina}`);
    expect(await printed(page)).toEqual([]);
    await backToTable(page);
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
  });

  test('one station down and another that may have printed: the order stays on screen (#1038)', async ({
    page,
  }) => {
    const setup = await makeSetup(page);
    await startOrder(page, setup);
    await tap(page, setup.taco);
    await tap(page, setup.agua);
    await page.evaluate(
      ([down, maybe]) => {
        const w = window as unknown as { printerDown: string; timeoutFor: string };
        w.printerDown = down ?? '';
        w.timeoutFor = maybe ?? '';
      },
      [setup.barra, setup.cocina],
    );
    await ticket(page).getByRole('button', { name: 'Enviar (2)' }).click();
    await page.getByTestId('print-unsure').getByRole('button', { name: 'Sí, salió' }).click();
    // The bar did not answer: the waiter is not sent away, the banner says so, and the bar's dish
    // still counts as sent (#1130).
    await expect(ticket(page)).toBeVisible();
    await expect(ticket(page).getByRole('alert')).toContainText(
      `No se imprimió la comanda de ${setup.barra}`,
    );
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
  });

  test('a hold on a dish that is the only one left unsent does not stop Enviar (#1038)', async ({
    page,
  }) => {
    const setup = await makeSetup(page);
    await startOrder(page, setup);
    await tap(page, setup.taco);
    await tap(page, setup.agua);
    await ticket(page)
      .getByRole('checkbox', { name: `No enviar ${setup.agua} todavía` })
      .click();
    await ticket(page)
      .getByRole('button', { name: `Quitar ${setup.taco}` })
      .click();
    // One dish left: no circles, and it goes.
    await expect(ticket(page).getByTestId('hold-line')).toHaveCount(0);
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await expect(page.getByTestId('sent-toast')).toContainText(`enviado a ${setup.barra}`);
    expect(await printed(page)).toHaveLength(1);
  });
});
