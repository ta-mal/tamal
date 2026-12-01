import type { Role } from '@tamal/api-client';
import { test as base, expect, type Page } from '@playwright/test';
import { API_URL } from '../playwright.config';
import { es } from '../src/strings';

export { expect };

/**
 * Every test starts with the app pointed at the mock API these tests started (the same
 * setting a person changes in the diagnostics screen), and with nobody signed in.
 */
export const test = base.extend({
  page: async ({ page }, run) => {
    await page.addInitScript((apiUrl) => {
      localStorage.setItem('tamal.apiBaseUrl', apiUrl);
    }, API_URL);
    await run(page);
  },
});

/** The four layouts of the frame, at the sizes the design was drawn for. */
export const SIZES = {
  phone: { width: 390, height: 844 },
  tabletPortrait: { width: 820, height: 1180 },
  tabletLandscape: { width: 1180, height: 820 },
  desktop: { width: 1440, height: 900 },
} as const;

export type SizeName = keyof typeof SIZES;
export const SIZE_NAMES = Object.keys(SIZES) as SizeName[];

/** What each role's navigation says, in order, as a person reads it. */
const ALL_PLACES = [
  'Mesas',
  'Caja',
  'Reportes',
  'Inventario',
  'Compras',
  'Costos',
  'Finanzas',
  'Alertas',
  'Menú',
  'Personal',
  'Dispositivos',
  'Ajustes',
];

export const PLACES: Record<Role, string[]> = {
  owner: ALL_PLACES,
  admin: ALL_PLACES,
  manager: ALL_PLACES.filter((place) => place !== 'Finanzas' && place !== 'Ajustes'),
  cashier: ['Mesas', 'Caja'],
  waiter: ['Mesas'],
  kitchen: ['Inventario'],
  support: ['Reportes', 'Inventario', 'Compras', 'Costos', 'Alertas'],
};

/** Chooses a demo role on the sign-in screen and waits for the frame. */
export async function signInAs(page: Page, role: Role): Promise<void> {
  await page.goto('/entrar');
  await page.getByRole('button', { name: new RegExp(`^${es.roles[role]}`) }).click();
  await expect(page.getByRole('navigation', { name: es.nav.label })).toBeVisible();
}

/** The navigation that is on screen: the bar on a phone, the rail from a tablet up. */
export function navigation(page: Page) {
  return page.getByRole('navigation', { name: es.nav.label });
}
