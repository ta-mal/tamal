import { expect, type Locator, type Page } from '@playwright/test';
import { enter, pairByLink } from './helpers';

/** The four layouts of the frame, at the sizes the design was drawn for. */
export const SIZES = {
  phone: { width: 390, height: 844 },
  tabletPortrait: { width: 820, height: 1180 },
  tabletLandscape: { width: 1180, height: 820 },
  desktop: { width: 1440, height: 900 },
} as const;

export type SizeName = keyof typeof SIZES;
export const SIZE_NAMES = Object.keys(SIZES) as SizeName[];

/** Every place of the navigation, in order, as a person reads it. */
export const ALL_PLACES = [
  'Mesas',
  'Caja',
  'Mi turno',
  'Ventas de hoy',
  'Impresoras',
  'Cocina',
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

/** The navigation on screen: the bar at the bottom of a phone, the rail from a tablet up. */
export function navigation(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Secciones' });
}

/** The names of the places in the navigation on screen, in order ("Más" and the number of alerts
 * left out). */
export async function places(page: Page): Promise<string[]> {
  const nav = navigation(page);
  await expect(nav).toBeVisible();
  const names = await nav.getByRole('button').allInnerTexts();
  return names
    .map((name) => (name.trim().split('\n')[0] ?? '').trim())
    .filter((name) => name !== 'Más');
}

/** Signs in on the manager's side with one of the mock's demo accounts. */
export async function signInDemo(page: Page, who: 'gerente' | 'dueño'): Promise<void> {
  await page.goto('/gerente');
  await page.getByRole('button', { name: `Probar como ${who}` }).click();
  await expect(navigation(page)).toBeVisible();
}

/**
 * Where a phone's bottom controls must end: the top of the tab bar, or the window's bottom on a
 * short phone's order, which hides the bar to keep two rows of dishes (#1260, round 8).
 */
export async function bottomEdge(page: Page): Promise<{ y: number }> {
  const bar = navigation(page);
  if (await bar.isVisible()) return { y: (await bar.boundingBox())?.y ?? 0 };
  return { y: page.viewportSize()?.height ?? 0 };
}

/**
 * Waits until every finite animation and transition on the page has ended (at most 5 s), so a
 * check that reads colours (axe) never measures a sheet halfway through its fade (#1754, as
 * accessibility.spec's `expectNoViolations`). A cancelled one (its element left) is over too.
 */
export async function animationsEnded(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.race([
      Promise.all(
        document
          .getAnimations()
          .filter((each) => each.effect?.getComputedTiming().iterations !== Infinity)
          .map((each) => each.finished.catch(() => undefined)),
      ),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]),
  );
}

/** Pairs a tablet and opens it with a demo person's PIN. */
export async function openTabletAs(page: Page, name: string, pin: string): Promise<void> {
  await pairByLink(page);
  await enter(page, name, pin);
  await expect(page.getByRole('heading', { name: `Hola, ${name}` })).toBeVisible();
}
