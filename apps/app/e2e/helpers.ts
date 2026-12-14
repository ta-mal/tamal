import { expect, type Page } from '@playwright/test';

/** The mock's fixed pairing tokens (apps/mock-api/README.md). Never valid on a real server. */
export const DEMO = {
  pairs: 'tamal_pair_demo-always-pairs__________________________',
  expired: 'tamal_pair_demo-always-expired________________________',
  used: 'tamal_pair_demo-always-used___________________________',
  taken: 'tamal_pair_demo-always-taken__________________________',
};
export const DEMO_QR = `https://tamal.app/p#${DEMO.pairs}`;

/**
 * Keeps what this test's tablet sells on the tablet: its push gets a server failure, so the
 * orders wait in its outbox and the sync engine goes on pulling (#143). Every browser's tests
 * share one mock with no reset, and an order that reached it would take its table for every
 * later test. Only a test that checks what reaches the server lets the push through, on a table
 * no other test uses.
 */
export async function keepSalesOnTablet(page: Page): Promise<void> {
  await page.route('**/v1/pos/sync/push', (route) =>
    route.fulfill({
      // A failure of the server's own, not `unavailable` (503): that one reads as no network,
      // which ends each cycle before its pull and shows "Sin conexión".
      status: 500,
      json: { error: { code: 'internal', message: 'e2e', message_es: 'e2e', details: [] } },
    }),
  );
}

/** Opens the pairing link the way a tablet's camera app would, and pairs. Gives the device id. */
export async function pairByLink(page: Page, code: string = DEMO.pairs): Promise<string> {
  await page.goto(`/p#${code}`);
  await expect(page.getByRole('heading', { name: 'Taquería El Güero, Centro' })).toBeVisible();
  const paired = page.waitForResponse((r) => r.url().endsWith('/v1/devices/pair') && r.ok());
  await page.getByRole('button', { name: 'Vincular', exact: true }).click();
  const body = (await (await paired).json()) as { device: { id: string } };
  await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
  return body.device.id;
}

export async function typePin(page: Page, pin: string): Promise<void> {
  for (const d of pin) {
    await page.locator('.pin-key', { hasText: new RegExp(`^${d}$`) }).click();
  }
}

/** Picks a person on the lock screen and types their PIN. */
export async function enter(page: Page, name: string, pin: string): Promise<void> {
  await page.getByRole('button', { name: new RegExp(`^${name} `) }).click();
  await expect(page.getByText(`Hola, ${name}. Escribe tu PIN.`)).toBeVisible();
  await typePin(page, pin);
}
