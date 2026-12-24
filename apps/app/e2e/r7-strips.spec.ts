import { expect, type Page, test } from '@playwright/test';
import { openPay, typePin } from './helpers';
import { withLocationLock } from './locationLock';
import { floorAsBeto, layoutProblems, makeReal, openTable, shot, SIZES } from './r7-helpers';
import { addDish, ticket } from './ticket-helpers';

/**
 * #1305, the order screen: "Cobros de la cuenta" shows a reversed payment and the one that
 * replaced it whole, the name of a takeout keeps its room beside "Cambiar nombre", and the seat
 * strip of a 1024 px tablet ends with its "+". Tables, dishes and names are the test's own.
 */

const TABLETS = SIZES.filter((s) => s.width > 720);
const OWNER = { Authorization: 'Bearer mock-owner' };
const payments = (page: Page) => page.getByRole('region', { name: 'Cobros de la cuenta' });

/** Pays `amount` pesos of the open check, in cash. */
async function payCash(page: Page, amount: number): Promise<void> {
  await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
  const pay = page.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByLabel('Monto a cobrar').fill(String(amount));
  await pay.getByLabel('Recibido').fill(String(amount));
  await pay.getByRole('button', { name: `Cobrar $${amount.toFixed(2)}` }).click();
  await expect(page.getByTestId('pay-left')).toBeVisible();
  await page.getByRole('button', { name: 'Listo' }).click();
}

for (const size of TABLETS) {
  test(`${size.name}: a reversed payment and the one that replaced it show whole`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const [dish] = await makeReal(page, 1, 3500);
    const label = await floorAsBeto(page, size);
    await openTable(page, label);
    await addDish(page, dish ?? '', false);
    await payCash(page, 10);
    await payments(page).getByRole('button', { name: 'Revertir' }).click();
    const reverse = page.getByRole('dialog', { name: /^Revertir el cobro de Efectivo/ });
    await reverse.getByRole('radio', { name: 'Se cobró mal' }).click();
    await reverse.getByRole('radio', { name: 'Marisol' }).click();
    await typePin(page, '1111');
    await expect(reverse).toHaveCount(0);
    await payCash(page, 10);
    await expect(payments(page).getByRole('listitem')).toHaveCount(2);
    await shot(page, 'r7-1305-payments-reversed');
    const list = payments(page).getByRole('list');
    expect(
      await list.evaluate((ul) => ul.scrollHeight - ul.clientHeight),
      'both payments lie whole in the strip',
    ).toBeLessThanOrEqual(1);
    expect(await layoutProblems(page, '.pos-order-strips'), 'clipped or overprinted').toEqual([]);
  });

  test(`${size.name}: the name of a takeout is whole beside "Cambiar nombre"`, async ({ page }) => {
    const [dish] = await makeReal(page, 1);
    await floorAsBeto(page, size);
    await page
      .getByRole('group', { name: 'Pedido sin mesa' })
      .getByRole('button', { name: 'Para llevar' })
      .click();
    const name = `Mario${Math.random().toString(36).slice(2, 6)}`;
    await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
    await page.getByRole('textbox', { name: 'Nombre' }).fill(name);
    await page.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByRole('dialog', { name: 'Nombre del pedido' })).toHaveCount(0);
    await addDish(page, dish ?? '', false);
    await shot(page, 'r7-1305-takeout-header');
    const title = page.locator('.pos-order-head').getByRole('heading', { name: new RegExp(name) });
    expect(
      await title.evaluate((h) => h.scrollWidth - h.clientWidth),
      'the name is not cut with an ellipsis',
    ).toBeLessThanOrEqual(1);
    expect(await layoutProblems(page, '.pos-order-head'), 'clipped or overprinted').toEqual([]);
  });
}

for (const size of TABLETS.filter((s) => s.width < 1200)) {
  test(`${size.name}: the seat strip ends with its "+" inside the ticket`, async ({ page }) => {
    test.setTimeout(150_000);
    await withLocationLock(async () => {
      const places = await page.request.get('/v1/locations', { headers: OWNER });
      const [first] = ((await places.json()) as { items: { id: string }[] }).items;
      const url = `/v1/locations/${first?.id ?? ''}`;
      const set = (on: boolean) =>
        page.request.patch(url, { headers: OWNER, data: { seats_enabled: on } });
      expect((await set(true)).ok()).toBe(true);
      try {
        const [dish] = await makeReal(page, 1);
        await page.setViewportSize(size);
        const label = await floorAsBeto(page, size);
        await openTable(page, label);
        await page.getByRole('button', { name: '4 personas', exact: true }).click();
        await addDish(page, dish ?? '', false);
        const strip = ticket(page).getByRole('group', { name: 'Asiento', exact: true });
        await expect(strip).toBeVisible();
        await shot(page, 'r7-1305-seat-strip');
        const row = strip.locator('.pos-seat-row');
        expect(
          await row.evaluate((el) => el.scrollWidth - el.clientWidth),
          'no chip is cut',
        ).toBeLessThanOrEqual(1);
        await expect(strip.getByRole('button', { name: 'Otro asiento' })).toBeInViewport({
          ratio: 1,
        });
      } finally {
        await set(false);
      }
    });
  });
}
