import { expect, type Page } from '@playwright/test';

/** The mock's fixed pairing tokens (apps/mock-api/README.md). Never valid on a real server. */
export const DEMO = {
  pairs: 'tamal_pair_demo-always-pairs__________________________',
  expired: 'tamal_pair_demo-always-expired________________________',
  used: 'tamal_pair_demo-always-used___________________________',
  taken: 'tamal_pair_demo-always-taken__________________________',
};
export const DEMO_QR = `https://tamal.app/p#${DEMO.pairs}`;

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
