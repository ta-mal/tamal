import { expect, type Page, test } from '@playwright/test';
import {
  backToTable,
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  openOrder,
  pairByLink,
  tapDish,
} from './helpers';

/**
 * "Repetir" a sent round (#1241, design 08 section 5.2): one tap copies the round as unsent
 * lines with the same options and note, "Deshacer" takes exactly those copies off, and "Enviar"
 * sends only them. The mock is shared and never reset: every dish here has a name of its own.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

async function post(page: Page, path: string, data: unknown): Promise<{ id: string }> {
  const answer = await page.request.post(`/v1${path}`, { headers: OWNER, data });
  expect(answer.ok()).toBe(true);
  return (await answer.json()) as { id: string };
}

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { printed: string[]; tamalPrinter: unknown };
    w.printed = [];
    w.tamalPrinter = {
      print: (job: { stationName: string; ticket: { title: string } }) => {
        w.printed.push(`${job.stationName}|${job.ticket.title}`);
        return Promise.resolve({ ok: true });
      },
    };
  });
}
const printed = (page: Page) =>
  page.evaluate(() => (window as unknown as { printed: string[] }).printed);

async function start(page: Page) {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const kitchen = ((await stations.json()) as { items: { id: string; name: string }[] }).items.find(
    (s) => s.name === 'Cocina',
  );
  if (category === undefined || kitchen === undefined) throw new Error('The demo has no menu.');
  const names = { cerveza: unique('Cerveza'), taco: unique('Taco') };
  for (const name of Object.values(names)) {
    await post(page, '/menu/items', {
      name,
      category_id: category.id,
      price: 4500,
      station_id: kitchen.id,
    });
  }
  const label = await giveOwnTable(page);
  await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  return names;
}

const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const unsentLines = (page: Page) => ticket(page).locator('.pos-tline:not(.is-sent)');

async function tapFace(page: Page, name: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
}

/** Two beers and a taco, sent: the round to repeat. */
async function sendRound(page: Page): Promise<{ cerveza: string; taco: string }> {
  const names = await start(page);
  await tapFace(page, names.cerveza);
  await tapFace(page, names.cerveza);
  await tapFace(page, names.taco);
  await openOrder(page);
  await ticket(page).getByRole('button', { name: 'Enviar (3)' }).click();
  await backToTable(page);
  await openOrder(page);
  await expect(ticket(page).locator('.pos-tline.is-sent')).toHaveCount(2);
  // `TAMAL_SHOTS=<folder>` takes a picture of the round, for the taste check.
  const out = process.env.TAMAL_SHOTS;
  if (out !== undefined) {
    const size = page.viewportSize();
    await page.screenshot({ path: `${out}/repeat-${String(size?.width)}-round.png` });
  }
  return names;
}

test.describe('Repetir a sent round (#1241)', () => {
  test('one tap brings the round back unsent, and Enviar sends only it', async ({ page }) => {
    await sendRound(page);
    const before = (await printed(page)).length;
    await expect(unsentLines(page)).toHaveCount(0);

    // The one tap.
    await ticket(page)
      .getByRole('button', { name: /^Repetir/ })
      .click();
    await expect(unsentLines(page)).toHaveCount(2);
    await expect(page.getByTestId('added-toast')).toContainText('Se repitieron 3');
    await expect(ticket(page).getByRole('button', { name: 'Enviar (3)' })).toBeVisible();
    // What was sent stays as it was.
    await expect(ticket(page).locator('.pos-tline.is-sent')).toHaveCount(2);

    await ticket(page).getByRole('button', { name: 'Enviar (3)' }).click();
    await backToTable(page);
    await openOrder(page);
    await expect(ticket(page).locator('.pos-tline.is-sent')).toHaveCount(4);
    // One ticket for the kitchen again, with the copies only.
    expect((await printed(page)).length).toBe(before + 1);
  });

  test('Deshacer takes off exactly the copies, and Repetir works again', async ({ page }) => {
    await sendRound(page);
    const repeat = ticket(page).getByRole('button', { name: /^Repetir/ });
    await repeat.click();
    await expect(unsentLines(page)).toHaveCount(2);
    await page.getByTestId('added-toast').getByRole('button', { name: 'Deshacer' }).click();
    await expect(unsentLines(page)).toHaveCount(0);
    await expect(ticket(page).locator('.pos-tline.is-sent')).toHaveCount(2);

    // A tap this soon after the first would count as a double tap; this one is deliberate.
    await page.waitForTimeout(800);
    await repeat.click();
    await expect(unsentLines(page)).toHaveCount(2);
  });

  test('Deshacer leaves a copy the waiter changed since', async ({ page }) => {
    const names = await sendRound(page);
    await ticket(page)
      .getByRole('button', { name: /^Repetir/ })
      .click();
    await expect(unsentLines(page)).toHaveCount(2);
    // The newest copy is the selected one: one more taco, by hand.
    await ticket(page)
      .getByRole('button', { name: `Agregar uno de ${names.taco}` })
      .click();
    await expect(unsentLines(page).filter({ hasText: names.taco })).toContainText('2');
    await page.getByTestId('added-toast').getByRole('button', { name: 'Deshacer' }).click();
    // Only the untouched copy (the beers) went; the taco the waiter changed stays.
    await expect(unsentLines(page)).toHaveCount(1);
    await expect(unsentLines(page)).toContainText(names.taco);
  });

  test('a double tap is one tap: the round is copied once', async ({ page }) => {
    await sendRound(page);
    await ticket(page)
      .getByRole('button', { name: /^Repetir/ })
      .dblclick();
    await expect(unsentLines(page)).toHaveCount(2);
    await expect(ticket(page).getByRole('button', { name: 'Enviar (3)' })).toBeVisible();
  });

  test('with no network the copies are made on the tablet all the same', async ({ page }) => {
    await sendRound(page);
    await page.context().setOffline(true);
    await ticket(page)
      .getByRole('button', { name: /^Repetir/ })
      .click();
    await expect(unsentLines(page)).toHaveCount(2);
    await expect(page.getByTestId('added-toast')).toContainText('Se repitieron 3');
    await page.context().setOffline(false);
  });

  test('after three rounds in the same minute, Repetir repeats exactly the last one (#1261)', async ({
    page,
  }) => {
    const names = await sendRound(page); // round 1: two beers and a taco (3 pieces)
    // Round 2: one taco. Round 3: two beers. All within seconds of each other.
    await tapFace(page, names.taco);
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await backToTable(page);
    await openOrder(page);
    await tapFace(page, names.cerveza);
    await tapFace(page, names.cerveza);
    await ticket(page).getByRole('button', { name: 'Enviar (2)' }).click();
    await backToTable(page);
    await openOrder(page);
    await expect(ticket(page).locator('.pos-tline.is-sent')).toHaveCount(4);

    // The head button is round 3 only: two beers, one line.
    await ticket(page)
      .getByRole('button', { name: /^Repetir/ })
      .first()
      .click();
    await expect(page.getByTestId('added-toast')).toContainText('Se repitieron 2');
    await expect(unsentLines(page)).toHaveCount(1);
    await expect(unsentLines(page)).toContainText(names.cerveza);
    await expect(ticket(page).getByRole('button', { name: 'Enviar (2)' })).toBeVisible();
    // With several rounds every one has its header (#1261), the latest too: three of them.
    await expect(ticket(page).getByTestId('round-head')).toHaveCount(3);
  });

  test('every round has its own header and Repetir, and it brings back what it lists (#1261)', async ({
    page,
  }) => {
    const names = await sendRound(page); // round 1: two beers and a taco (3 pieces)
    // A later "Enviar" is a round of its own, even seconds later: it has its own round id.
    await tapFace(page, names.taco);
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await backToTable(page);
    await openOrder(page);
    // Two rounds: a header on each saying how many dishes it holds, and the head's button says
    // it is the last one.
    const heads = ticket(page).getByTestId('round-head');
    await expect(heads).toHaveCount(2);
    await expect(heads.nth(0)).toContainText('3 artículos');
    await expect(heads.nth(1)).toContainText('1 artículo');
    await expect(ticket(page).getByRole('button', { name: 'Repetir última' })).toHaveCount(1);
    // The first round's own button: its three dishes come back, not the latest one's taco.
    await heads
      .nth(0)
      .getByRole('button', { name: /^Repetir/ })
      .click();
    await expect(page.getByTestId('added-toast')).toContainText('Se repitieron 3');
    await expect(unsentLines(page)).toHaveCount(2);
  });

  test('after several sends each header repeats exactly its own round, in either order (#1261)', async ({
    page,
  }) => {
    const names = await sendRound(page); // round 1: two beers and a taco
    for (const [dish, count] of [
      [names.taco, 1],
      [names.cerveza, 1],
    ] as const) {
      await tapFace(page, dish);
      await ticket(page)
        .getByRole('button', { name: `Enviar (${String(count)})` })
        .click();
      await backToTable(page);
      await openOrder(page);
    }
    const heads = ticket(page).getByTestId('round-head');
    await expect(heads).toHaveCount(3);
    // The middle header is the taco alone: one piece, one new line.
    await heads
      .nth(1)
      .getByRole('button', { name: /^Repetir/ })
      .click();
    await expect(page.getByTestId('added-toast')).toContainText('Se repitió 1');
    await expect(unsentLines(page)).toHaveCount(1);
    await expect(unsentLines(page)).toContainText(names.taco);
  });
});

test.describe('Repetir on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the sheet has Repetir on the round, and it adds the copies', async ({ page }) => {
    await sendRound(page);
    await ticket(page)
      .getByRole('button', { name: /^Repetir/ })
      .click();
    await expect(unsentLines(page)).toHaveCount(2);
    await expect(ticket(page).getByRole('button', { name: 'Enviar (3)' })).toBeVisible();
  });
});
