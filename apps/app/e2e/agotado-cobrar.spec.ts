import { expect, type Page, test } from './base';
import {
  backToTable,
  enter,
  giveOwnTable,
  keepSalesOnTablet,
  openOrder,
  pairByLink,
  tapDish,
} from './helpers';
import { floorAsAna, makeDishes, menu, OWNER, openOwnTable, ticket, unique } from './r6-helpers';
import { addDish, payPart, split } from './ticket-helpers';

/**
 * #1626: a dish nobody sent that ran out is never charged and never counted as waiting to go.
 * Cobrar asks, says it comes off the bill and takes it off; the leave question counts only what
 * can go; and on a phone "Cambiar" closes the order's sheet so the menu is one tap away.
 * Every dish and table here is this test's own; each dish marked agotado is put back at the end.
 */

const marked: string[] = [];

async function runOut(page: Page, id: string): Promise<void> {
  marked.push(id);
  const answer = await page.request.patch(`/v1/menu/items/${id}`, {
    headers: OWNER,
    data: { is_available: false },
  });
  expect(answer.ok()).toBe(true);
}

async function cocina(page: Page): Promise<string> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  if (kitchen === undefined) throw new Error('The demo has no Cocina station.');
  return kitchen.id;
}

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

const line = (page: Page, name: string) => ticket(page).locator('.pos-tline', { hasText: name });
const pay = (page: Page) => page.getByRole('dialog', { name: 'Cobrar' });
const total = (page: Page) => page.getByTestId('order-total');

/** Beto (a cashier, who may charge) on his own table, with two $45.00 dishes of this test. */
async function cashierTable(page: Page): Promise<{ gringa: string; taco: string; id: string }> {
  await page.setViewportSize({ width: 1280, height: 800 });
  const gringa = unique('Gringa');
  const taco = unique('Taco');
  const [id] = await makeDishes(page, [gringa, taco], { station_id: await cocina(page) });
  await plugPrinter(page);
  const label = await giveOwnTable(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await openOwnTable(page, label);
  return { gringa, taco, id: id ?? '' };
}

async function waitSoldOut(page: Page, name: string): Promise<void> {
  await expect(line(page, name).getByTestId('line-sold-out')).toBeVisible({ timeout: 30_000 });
}

test.describe('a sold-out dish nobody sent (#1626)', () => {
  test.setTimeout(120_000);
  test.afterEach(async ({ request }) => {
    for (const id of marked.splice(0)) {
      await request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_available: true } })
        .catch(() => undefined);
    }
  });

  test('"Enviar y cobrar" takes the sold-out dish off the bill before the pay sheet', async ({
    page,
  }) => {
    const { gringa, taco, id } = await cashierTable(page);
    await addDish(page, gringa, false);
    await addDish(page, taco, false);
    await expect(total(page)).toHaveText('$90.00');
    await runOut(page, id);
    await waitSoldOut(page, gringa);
    await ticket(page)
      .getByRole('button', { name: /^Cobrar/ })
      .click();
    // The question counts only the dish that can go, and says the other comes off the bill.
    const question = page.getByRole('dialog', { name: 'Hay 1 platillo sin enviar' });
    await expect(question).toBeVisible();
    await expect(question.getByTestId('sold-out-off-bill')).toHaveText(
      '1 platillo agotado no se envió: se quita de la cuenta',
    );
    await question.getByRole('button', { name: 'Enviar y cobrar' }).click();
    await expect(pay(page)).toBeVisible();
    await expect(total(page)).toHaveText('$45.00');
    await expect(line(page, gringa)).toHaveCount(0);
  });

  test('with only the sold-out dish unsent, "Quitar y cobrar" charges the rest', async ({
    page,
  }) => {
    const { gringa, taco, id } = await cashierTable(page);
    await addDish(page, taco, false);
    await ticket(page).getByRole('button', { name: 'Enviar (1)' }).click();
    await backToTable(page);
    await expect(line(page, taco).getByText(/^Enviado \d\d:\d\d$/)).toBeVisible();
    await addDish(page, gringa, false);
    await expect(total(page)).toHaveText('$90.00');
    await runOut(page, id);
    await waitSoldOut(page, gringa);
    await ticket(page)
      .getByRole('button', { name: /^Cobrar/ })
      .click();
    const question = page.getByRole('dialog', { name: 'Hay 1 platillo agotado sin enviar' });
    await expect(question).toBeVisible();
    await expect(question.getByRole('button', { name: 'Cobrar sin enviar' })).toHaveCount(0);
    await question.getByRole('button', { name: 'Quitar y cobrar' }).click();
    await expect(pay(page)).toBeVisible();
    await expect(total(page)).toHaveText('$45.00');
    await expect(line(page, gringa)).toHaveCount(0);
  });

  test('a part already paid keeps the sold-out dish charged, and the next part can still pay', async ({
    page,
  }) => {
    const { gringa, taco, id } = await cashierTable(page);
    await addDish(page, gringa, false);
    await addDish(page, taco, false);
    await expect(total(page)).toHaveText('$90.00');
    await split(page, 2);
    await payPart(page);
    const done = page.getByRole('dialog', { name: 'Cobrado' });
    await done.getByRole('button', { name: 'Listo' }).click();
    await expect(done).toBeHidden();
    await runOut(page, id);
    await waitSoldOut(page, gringa);
    // The paid part's payment is never rewritten, so the dish cannot come off: Cobrar asks only
    // about sending, and the pay sheet opens for the second part.
    await page.locator('.pos-pay-button').click();
    const question = page.getByRole('dialog', { name: 'Hay 1 platillo sin enviar' });
    await expect(question).toBeVisible();
    await expect(question.getByTestId('sold-out-off-bill')).toHaveCount(0);
    await question.getByRole('button', { name: 'Cobrar sin enviar' }).click();
    await expect(pay(page)).toBeVisible();
    await expect(total(page)).toHaveText('$90.00');
  });

  test('leaving asks about the dish that can go and names the sold-out one apart', async ({
    page,
  }) => {
    const { gringa, taco, id } = await cashierTable(page);
    await addDish(page, gringa, false);
    await addDish(page, taco, false);
    await runOut(page, id);
    await waitSoldOut(page, gringa);
    await page.getByRole('button', { name: 'Volver a las mesas' }).first().click();
    const question = page.getByRole('dialog', { name: 'Hay 1 platillo sin enviar' });
    await expect(question).toBeVisible();
    await expect(question.getByTestId('sold-out-leave')).toHaveText(
      '1 platillo agotado: quítalo o cámbialo',
    );
    await question.getByRole('button', { name: 'Dejar sin enviar' }).click();
    await expect(page.getByRole('button', { name: 'Volver a las mesas' })).toHaveCount(0);
  });

  test('on a phone, Cambiar closes the order sheet and one tap on the menu swaps the dish', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const gringa = unique('Gringa');
    const campechana = unique('Campechana');
    const [id] = await makeDishes(page, [gringa, campechana], { station_id: await cocina(page) });
    await plugPrinter(page);
    const label = await floorAsAna(page);
    await openOwnTable(page, label);
    await addDish(page, gringa, true);
    await runOut(page, id ?? '');
    const bar = page.getByRole('button', { name: /^Ver pedido/ });
    // The bar never counts the sold-out dish as waiting to go.
    await expect(bar).toContainText('1 agotado', { timeout: 30_000 });
    await openOrder(page);
    const swap = line(page, gringa).getByTestId('swap-line');
    await expect(swap).toBeVisible();
    await expect(line(page, gringa)).toContainText('Sin cebolla');
    let taps = 0;
    await swap.click();
    taps += 1;
    // The sheet is gone and the menu says what the next tap does.
    await expect(bar).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('swap-pick')).toContainText(
      `Toca el platillo que sustituye a ${gringa}`,
    );
    await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(campechana);
    const face = menu(page).getByRole('button', { name: campechana });
    await expect(face).toBeVisible();
    await tapDish(face);
    taps += 1;
    expect(taps).toBe(2);
    await expect(page.getByTestId('swap-pick')).toHaveCount(0);
    await expect(bar).toContainText('1 sin enviar');
    await openOrder(page);
    await expect(line(page, campechana)).toContainText('Sin cebolla');
    await expect(line(page, campechana).getByTestId('line-sold-out')).toHaveCount(0);
    await expect(line(page, gringa)).toHaveCount(0);
  });
});
