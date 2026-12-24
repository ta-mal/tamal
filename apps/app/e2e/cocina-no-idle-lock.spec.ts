import { expect, test } from '@playwright/test';
import { enter, keepSalesOnTablet, pairByLink } from './helpers';
import { floorAsAna } from './r6-helpers';
import { navigation } from './shell-helpers';

/**
 * TM-1450 (blind r10): Cocina is a wall display. A tablet showing it keeps the tickets on screen
 * when nobody touches it; every other place still locks after the idle minutes.
 */

const SIZES = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

test('a waiter on Cocina stays unlocked, and Mesas locks again 3 minutes after leaving it', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.clock.install();
  await floorAsAna(page);
  const places = navigation(page);
  await places.getByRole('button', { name: 'Cocina', exact: true }).click();
  await expect(page.getByTestId('cocina')).toBeVisible();

  await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
  for (let s = 0; s < 240; s += 10) await page.clock.runFor(10_000);
  await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toHaveCount(0);

  await places.getByRole('button', { name: 'Mesas', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
  for (let s = 0; s < 190; s += 10) await page.clock.runFor(10_000);
  await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
});

for (const size of SIZES) {
  test(`${size.width}x${size.height}: a cook's Cocina does not idle-lock`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size);
    await page.clock.install();
    await keepSalesOnTablet(page);
    await pairByLink(page);
    await enter(page, 'Chuy', '4444');
    await expect(page.getByTestId('cocina')).toBeVisible();

    // Five quiet minutes, with no request in flight while the fake clock jumps.
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    for (let s = 0; s < 300; s += 10) await page.clock.runFor(10_000);

    await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toHaveCount(0);
    await expect(page.getByTestId('cocina')).toBeVisible();
  });
}
