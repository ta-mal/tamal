import { expect, test } from '@playwright/test';
import {
  enter,
  floorDrawn,
  giveOwnTable,
  keepSalesOnTablet,
  leaveOrder,
  pairByLink,
} from './helpers';
import { makeDishes, tapFace, unique } from './r6-helpers';

/**
 * A wide card must not widen the phone's floor (#1285, flaky r6-floor at 360x640 in Firefox).
 * The floor is one grid column. A column sized by its content grows to the widest card of the
 * "Sin mesa" list (a long name, or a long table label with a "Pagada · por cerrar" pill), and the
 * whole floor, the tables with it, then sticks out of the screen on the right. The shared mock
 * holds such cards whenever other tests' orders are in that stage, so the failure came and went.
 */
for (const size of [
  { name: 'phone-360x640', width: 360, height: 640 },
  { name: 'phone-390x667', width: 390, height: 667 },
]) {
  test(`${size.name}: a takeout with a name of one long word keeps the floor inside the screen`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await giveOwnTable(page);
    const dish = unique('Agua');
    await makeDishes(page, [dish]);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await floorDrawn(page); // the tables come from the first download (#1345)
    await expect(page.locator('.pos-table').first()).toBeVisible();

    const name = `Q${'w'.repeat(30)}${unique('')}`.slice(0, 40);
    await page
      .getByRole('group', { name: 'Pedido sin mesa' })
      .getByRole('button', { name: 'Para llevar' })
      .click();
    await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
    await page.getByRole('textbox', { name: 'Nombre' }).fill(name);
    await page.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByRole('dialog', { name: 'Nombre del pedido' })).toHaveCount(0);
    await tapFace(page, dish);
    await leaveOrder(page);
    await page.getByRole('button', { name: 'Todas', exact: true }).click();
    // The takeouts other tests left may fold this one away (#1300): open them all.
    const all = page.getByRole('button', { name: /^Ver todos/ });
    if (await all.isVisible()) await all.click();
    await expect(page.locator('.pos-card', { hasText: name.slice(0, 12) })).toBeVisible();

    const sticking = await page.evaluate(
      () =>
        [...document.querySelectorAll('.pos-floor .pos-table, .pos-floor .pos-card')]
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1)).length,
    );
    expect(sticking, 'tiles and cards outside the screen').toBe(0);
  });
}
