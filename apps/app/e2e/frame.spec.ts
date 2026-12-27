import { expect, type Page, test } from './base';
import { navigation, places, signInDemo, SIZE_NAMES, SIZES } from './shell-helpers';

/**
 * The frame's four layouts (#139), chosen by the width of the app, not the device: a phone has
 * a bar at the bottom with "Más"; a tablet in portrait an icon rail; a tablet in landscape and a
 * computer a rail with names, grouped.
 */

async function noSidewaysScroll(page: Page): Promise<void> {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide).toBeLessThanOrEqual(0);
}

/** Every control of the navigation is at least 48 px each way: a thumb on a busy floor. */
async function bigEnoughTargets(page: Page): Promise<void> {
  const boxes = await navigation(page)
    .getByRole('button')
    .evaluateAll((buttons) =>
      buttons.map((b) => {
        const r = b.getBoundingClientRect();
        return { name: b.textContent, width: r.width, height: r.height };
      }),
    );
  expect(boxes.length).toBeGreaterThan(0);
  for (const box of boxes) {
    expect(box.width, box.name).toBeGreaterThanOrEqual(48);
    expect(box.height, box.name).toBeGreaterThanOrEqual(48);
  }
}

async function railWidth(page: Page): Promise<number> {
  const box = await navigation(page).boundingBox();
  return box?.width ?? 0;
}

test.describe('the four layouts (#139)', () => {
  test('phone: a bar at the bottom, and the rest behind "Más"', async ({ page }) => {
    await page.setViewportSize(SIZES.phone);
    await signInDemo(page, 'dueño');
    expect(await places(page)).toEqual(['Mesas', 'Caja', 'Mi turno', 'Reportes']);
    const bar = await navigation(page).boundingBox();
    expect(bar).not.toBeNull();
    // At the bottom of the screen, across it.
    expect((bar?.y ?? 0) + (bar?.height ?? 0)).toBeGreaterThan(SIZES.phone.height - 4);
    expect(bar?.width ?? 0).toBeGreaterThan(SIZES.phone.width - 4);

    await navigation(page).getByRole('button', { name: 'Más' }).click();
    const sheet = page.getByRole('dialog', { name: 'Más secciones' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('button')).toHaveText([
      /^Inventario/,
      /^Compras/,
      /^Costos/,
      /^Finanzas/,
      /^Alertas/,
      /^Menú/,
      /^Personal/,
      /^Dispositivos/,
      /^Ajustes/,
      /^Ventas de hoy/,
      /^Impresoras/,
      /^Cocina/,
      'Cerrar',
    ]);
    await sheet.getByRole('button', { name: /^Ajustes/ }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Ajustes del restaurante' })).toBeVisible();
    // "Más" shows that the current place is one of its own.
    await expect(navigation(page).getByRole('button', { name: 'Más' })).toHaveClass(/is-current/);
  });

  test('"Más" closes with Escape and gives the focus back', async ({ page }) => {
    await page.setViewportSize(SIZES.phone);
    await signInDemo(page, 'dueño');
    const more = navigation(page).getByRole('button', { name: 'Más' });
    await more.click();
    await expect(page.getByRole('dialog', { name: 'Más secciones' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(more).toBeFocused();
  });

  test('tablet portrait: a narrow rail of icons, every place in it', async ({ page }) => {
    await page.setViewportSize(SIZES.tabletPortrait);
    await signInDemo(page, 'dueño');
    expect(await places(page)).toHaveLength(16);
    const width = await railWidth(page);
    expect(width).toBeGreaterThan(60);
    expect(width).toBeLessThan(120);
    await expect(navigation(page).getByText('Negocio', { exact: true })).toBeHidden();
  });

  test('tablet landscape and computer: a rail with names, in groups', async ({ page }) => {
    await page.setViewportSize(SIZES.tabletLandscape);
    await signInDemo(page, 'dueño');
    await expect(navigation(page).getByText('Negocio', { exact: true })).toBeVisible();
    const landscape = await railWidth(page);
    expect(landscape).toBeGreaterThanOrEqual(180);

    await page.setViewportSize(SIZES.desktop);
    await expect.poll(() => railWidth(page)).toBeGreaterThan(landscape);
  });

  test('turning the tablet changes the layout at once, and keeps the place', async ({ page }) => {
    await page.setViewportSize(SIZES.tabletLandscape);
    await signInDemo(page, 'dueño');
    await navigation(page).getByRole('button', { name: 'Compras' }).click();
    await page.setViewportSize(SIZES.phone);
    await expect(page.getByRole('heading', { name: 'Compras', level: 1 })).toBeVisible();
    await expect(navigation(page).getByRole('button', { name: 'Más' })).toHaveClass(/is-current/);
    await page.setViewportSize(SIZES.tabletPortrait);
    await expect(navigation(page).getByRole('button', { name: 'Compras' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  for (const size of SIZE_NAMES) {
    test(`${size}: nothing wider than the screen, every target 48 px or more`, async ({ page }) => {
      await page.setViewportSize(SIZES[size]);
      await signInDemo(page, 'dueño');
      await noSidewaysScroll(page);
      await bigEnoughTargets(page);
      await navigation(page).getByRole('button', { name: 'Reportes' }).click();
      await expect(page.getByRole('heading', { name: 'Reportes', level: 1 })).toBeVisible();
      await noSidewaysScroll(page);
    });
  }

  test('the keyboard reaches the navigation and lands on the screen it opens', async ({ page }) => {
    await signInDemo(page, 'dueño');
    const reports = navigation(page).getByRole('button', { name: 'Reportes' });
    await reports.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Reportes', level: 1 })).toBeFocused();
  });
});
