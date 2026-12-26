import { expect, test } from './base';
import { enter, floorDrawn, giveOwnTable, leaveOrder, pairByLink } from './helpers';
import { expectNoSideScroll, makeDishes, menu, shot, tapFace, unique } from './r6-helpers';

/**
 * D29 (design 9 and 10): with no internet the chip says "Sin internet · se guarda aquí" and a
 * tap on it explains; orders that waited more than 10 minutes also get a quiet line on Mesas.
 */

const SIZES = [
  { width: 360, height: 640 },
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
] as const;

for (const size of SIZES) {
  test(`the offline chip words and explains itself at ${size.width}x${size.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await pairByLink(page);
    await enter(page, 'Ana', '3333');
    await expect(page.getByText('Al día', { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await enter(page, 'Ana', '3333');
    const chip = page.getByRole('button', { name: 'Sin internet · se guarda aquí' });
    await expect(chip).toBeVisible({ timeout: 30_000 });
    // The chip shows before the Mesas screen's code and styles arrive; they change the greeting's
    // layout and move the chip between the press and the release, so the click is lost (main CI
    // 51237977022). Settled means the screen below the greeting is drawn.
    await floorDrawn(page);
    await expect(page.getByTestId('sync-explain')).toHaveCount(0);
    await chip.click();
    await expect(page.getByTestId('sync-explain')).toContainText(
      'se guardan en este equipo y se suben solas cuando vuelva el internet',
    );
    await expect(page.getByTestId('sync-explain')).toContainText(
      'Los otros equipos no ven los pedidos nuevos hasta entonces',
    );
    await expectNoSideScroll(page);
    await shot(page, `sync-offline-${size.width}x${size.height}`);
    // TM-1590: the chip is 28 px tall like every chip, and the 44 px a finger needs lie around it
    // (its ::after): a press 20 px above its middle still lands on it.
    const box = await chip.boundingBox();
    expect(box?.height ?? 0).toBeLessThan(44);
    // Above only: the open explanation lies just under the chip.
    for (const dy of [-20, -16]) {
      const hit = await chip.evaluate((el, y) => {
        const r = el.getBoundingClientRect();
        const found = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2 + y);
        return found === el;
      }, dy);
      expect(hit, `a press ${String(dy)} px from the middle lands on the chip`).toBe(true);
    }
    // A second tap puts it away again.
    await chip.click();
    await expect(page.getByTestId('sync-explain')).toHaveCount(0);
  });
}

test('orders waiting over 10 minutes get a quiet line on Mesas, not before', async ({ page }) => {
  await page.clock.install();
  const [dish] = await makeDishes(page, [unique('Espera')]);
  expect(dish).toBeDefined();
  const names = await page.request.get(`/v1/menu/items/${dish ?? ''}`, {
    headers: { Authorization: 'Bearer mock-owner' },
  });
  const name = ((await names.json()) as { name: string }).name;
  const label = await giveOwnTable(page);
  await pairByLink(page);
  await enter(page, 'Ana', '3333');
  await floorDrawn(page);
  await page
    .locator('.pos-table', { has: page.locator('.pos-table-label', { hasText: label }) })
    .click();
  await expect(menu(page)).toBeVisible();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await expect(menu(page).getByRole('button', { name: new RegExp(name) })).toBeVisible();
  // The screens are loaded: now the network goes.
  await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
  await tapFace(page, name);
  await leaveOrder(page);
  await expect(page.getByTestId('outbox-count')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Sin internet · se guarda aquí' })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId('waiting-line')).toHaveCount(0);
  // Nine minutes on: still quiet.
  await page.clock.setSystemTime(Date.now() + 9 * 60_000);
  await page.clock.runFor(31_000);
  await expect(page.getByTestId('waiting-line')).toHaveCount(0);
  // Past ten: the line says how many wait.
  await page.clock.setSystemTime(Date.now() + 11 * 60_000);
  await page.clock.runFor(31_000);
  await expect(page.getByTestId('waiting-line')).toContainText(
    'pedido espera internet. Se guarda en este equipo.',
  );
  await shot(page, 'waiting-line');
});
