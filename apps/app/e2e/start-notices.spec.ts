import { expect, type Page, test } from '@playwright/test';
import { pairByLink } from './helpers';

/**
 * #822: the lock screen's "Sin internet" and "un-paired" notices must not wait for the local
 * database. Here its code never arrives (the dynamic import of the wasm driver is held), which
 * is a cold dev server at its worst: only the start-up check can tell.
 */
async function holdTheDatabase(page: Page): Promise<() => void> {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/db/drivers/wasm*', async (route) => {
    await held;
    await route.abort();
  });
  return release;
}

test.describe('start-up notices with the local database still opening (#822)', () => {
  test('no network: the lock screen says so', async ({ page }) => {
    await pairByLink(page);
    const release = await holdTheDatabase(page);
    await page.route('**/v1/**', (route) => route.abort('internetdisconnected'));
    // Not "load": the held module is part of the page's load.
    await page.reload({ waitUntil: 'commit' });
    await expect(page.getByText('Sin internet: puedes entrar con tu PIN.')).toBeVisible();
    release();
  });

  test('a tablet a manager un-paired says so', async ({ page, request }) => {
    const deviceId = await pairByLink(page);
    const gone = await request.delete(`/v1/devices/${deviceId}`, {
      headers: { Authorization: 'Bearer mock-manager' },
    });
    expect(gone.status()).toBe(204);
    const release = await holdTheDatabase(page);
    await page.reload({ waitUntil: 'commit' });
    await expect(
      page.getByRole('heading', { name: 'Un gerente desvinculó esta tablet' }),
    ).toBeVisible();
    release();
  });
});
