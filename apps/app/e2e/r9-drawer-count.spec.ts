import { expect } from '@playwright/test';
import { enter, keepSalesOnTablet, pairByLink } from './helpers';
import { shot } from './r7-helpers';
import { navigation } from './shell-helpers';
import { test } from './scoped';

/**
 * #1426: while the cashier counts the drawer, the running total "Contado" stays in view in the
 * sheet's footer beside "Cerrar y ver el corte", however many of the 11 rows scroll. Every size
 * that has Caja. Each test pairs a tablet of its own (the mock is shared).
 */

const SIZES = [
  { name: 'tablet-1280x800', width: 1280, height: 800 },
  { name: 'tablet-1024x768', width: 1024, height: 768 },
  { name: 'phone-390x844', width: 390, height: 844 },
  { name: 'phone-360x640', width: 360, height: 640 },
] as const;

for (const size of SIZES) {
  test(`${size.name}: the counted total stays in view while counting (#1426)`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(size);
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Beto', '2222');
    await navigation(page).getByRole('button', { name: 'Caja' }).click();
    await page.getByLabel('Fondo de caja').fill('1000');
    await page.getByRole('button', { name: 'Abrir turno' }).click();
    await page.getByRole('button', { name: 'Cerrar turno' }).click();

    const count = page.getByRole('dialog', { name: 'Contar el cajón' });
    await expect(count).toBeVisible();
    // The bottom row is the one furthest from the total's old place: the count starts there.
    await count.getByRole('button', { name: 'Más $500.00' }).click();
    await count.getByRole('button', { name: 'Más $500.00' }).click();
    await count.getByRole('button', { name: 'Más $100.00' }).click();
    const total = count.getByTestId('counted-total');
    await expect(total).toHaveText('Contado: $1,100.00');
    await shot(page, 'r9-drawer-count');
    await expect(total).toBeInViewport({ ratio: 1 });

    // Scrolled to the last row, the total is still there, over the buttons it belongs to.
    await count.getByLabel('Cuántos $0.50').scrollIntoViewIfNeeded();
    await expect(total).toBeInViewport({ ratio: 1 });
    const close = count.getByRole('button', { name: 'Cerrar y ver el corte' });
    await expect(close).toBeInViewport({ ratio: 1 });
    const [t, c] = await Promise.all([total.boundingBox(), close.boundingBox()]);
    expect(
      t !== null && c !== null && t.y + t.height <= c.y + 1,
      'the total is above the button',
    ).toBe(true);
  });
}
