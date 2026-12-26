import { expect, type Page, test } from './base';
import { enter, floorDrawn, giveOwnTable, leaveOrder, pairByLink, tapDish } from './helpers';
import {
  expectNoSideScroll,
  makeDishes,
  menu,
  openOwnTable,
  shot,
  ticket,
  unique,
} from './r6-helpers';

/**
 * TM-1563 (waiter loop r7): with no internet the screens say the orders are kept on this device,
 * never "Al día" next to "1 sin subir"; the order screen carries the same chip; Enviar does not
 * blame the printer for the lost connection; and back online one notice says they went up.
 * These tests let the push through (no `keepSalesOnTablet`): each sells on its own table only.
 */

const CHIP = 'Sin internet · se guarda aquí';
const OLD_CHIP = 'Sin internet: la tablet sigue funcionando.';
const visible = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });

/** Ana on her own table's order, the dish found in the menu (the screens are loaded). */
async function onOrder(page: Page): Promise<string> {
  const label = await giveOwnTable(page);
  const name = unique('Sope');
  await makeDishes(page, [name]);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await floorDrawn(page);
  await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 30_000 });
  await openOwnTable(page, label);
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await expect(menu(page).getByRole('button', { name: new RegExp(name) })).toBeVisible();
  return name;
}

/** Back on Mesas with the order kept: the chip says so and never "Al día". */
async function floorSaysKept(page: Page): Promise<void> {
  await expect(page.getByRole('region', { name: 'Mesas', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: CHIP })).toBeVisible({ timeout: 15_000 });
  await expect(visible(page, 'outbox-count')).toHaveText('1 sin subir');
  await expect(page.getByText('Al día', { exact: true })).toHaveCount(0);
  // TM-1568: one "Sin internet" chip on Mesas, not the greeting's second one.
  await expect(page.getByText(OLD_CHIP)).toHaveCount(0);
}

/** The connection is back: the order goes up, one notice says so, then "Al día". */
async function backOnline(page: Page): Promise<void> {
  await expect(visible(page, 'uploaded-notice')).toHaveText('Listo: se subió 1 pedido', {
    timeout: 30_000,
  });
  await expect(visible(page, 'outbox-count')).toHaveCount(0);
  // The notice takes the status chip's place: the tables stay put when it goes (as #1306's
  // join notice, which can be up at the same time).
  const during = await firstTableTop(page);
  await expect(visible(page, 'uploaded-notice')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByText('Al día', { exact: true })).toBeVisible();
  expect(await firstTableTop(page), 'the tables did not move when the notice went').toBe(during);
}

async function firstTableTop(page: Page): Promise<number> {
  return page.evaluate(() => {
    let first = Infinity;
    for (const el of document.querySelectorAll('.pos-table')) {
      first = Math.min(first, Math.round(el.getBoundingClientRect().top));
    }
    return first;
  });
}

for (const size of [
  { width: 390, height: 844 },
  { width: 360, height: 640 },
]) {
  const tag = `${String(size.width)}x${String(size.height)}`;
  test(`a phone with no Wi-Fi at ${tag}: the order is kept, Enviar does not blame the printer, and it goes up`, async ({
    page,
  }) => {
    await noWifi(page, size, tag);
  });
}

async function noWifi(page: Page, size: { width: number; height: number }, tag: string) {
  test.setTimeout(150_000);
  await page.setViewportSize(size);
  const name = await onOrder(page);
  await page.context().setOffline(true);
  // The order screen, where the waiter works, says it at once (no sale needed).
  const chip = page.getByRole('button', { name: CHIP });
  await expect(chip).toBeVisible({ timeout: 15_000 });
  await chip.click();
  await expect(visible(page, 'sync-explain')).toContainText('se guardan en este equipo');
  await chip.click();
  await expect(visible(page, 'sync-explain')).toHaveCount(0);

  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  const send = ticket(page).getByRole('button', { name: /^Enviar/ });
  await expect(send).toContainText('(1)', { timeout: 15_000 });
  await send.click();
  const alert = ticket(page).getByRole('alert');
  await expect(alert).toContainText('quedó guardado en este equipo y se sube solo', {
    timeout: 30_000,
  });
  await expect(alert).not.toContainText(/impresora no responde/i);
  // TM-1568 (round 8): yellow as the chip, and no "Reimprimir" in it: a tap would fail the same way.
  await expect(alert).toHaveClass(/is-warn/);
  await expect(alert.getByTestId('reprint-kitchen')).toHaveCount(0);
  // The phone's bar says it in short, not "Enviado, no se imprimió".
  await expect(ticket(page)).toContainText('Guardado, sin internet');
  // On one line, as "Enviado, no se imprimió" was, down to 360 px.
  const bar = ticket(page).getByText('Guardado, sin internet', { exact: true });
  expect((await bar.boundingBox())?.height ?? 99).toBeLessThan(30);
  await expect(ticket(page)).not.toContainText('Enviado, no se imprimió');
  await expectNoSideScroll(page);
  await shot(page, `tm1563-phone-order-offline-${tag}`);

  await leaveOrder(page);
  await floorSaysKept(page);
  await shot(page, `tm1563-phone-floor-offline-${tag}`);

  await page.context().setOffline(false);
  await backOnline(page);
  await shot(page, `tm1563-phone-floor-back-${tag}`);
}

test('a Wi-Fi with no internet (the device says online): the same words, and the notice when back', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const name = await onOrder(page);
  // Every call fails while the browser still says it is online.
  await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
  expect(await page.evaluate(() => navigator.onLine)).toBe(true);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByRole('button', { name: CHIP }).filter({ visible: true })).toHaveCount(1, {
    timeout: 30_000,
  });
  await shot(page, 'tm1563-tablet-order-offline');
  await leaveOrder(page);
  await floorSaysKept(page);
  await shot(page, 'tm1563-tablet-floor-offline');

  await page.unroute('**/v1/**');
  await backOnline(page);
});
