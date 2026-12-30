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

/** The owner's rail in the office, in order, as a person reads it. */
export const OFFICE = [
  'Finanzas',
  'Reportes',
  'Inventario',
  'Costos',
  'Menú',
  'Personal',
  'Más',
  'Punto de venta',
];

/** The point of sale of who may do everything on it, on a paired tablet. */
export const POS = ['Mesas', 'Caja', 'Mi turno', 'Ventas de hoy', 'Impresoras', 'Cocina'];

/** The navigation on screen: the bar at the bottom of a phone, the rail from a tablet up. */
export function navigation(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Secciones', exact: true });
}

/** The names in the navigation on screen, in order, without the number of alerts. */
export async function places(page: Page): Promise<string[]> {
  const nav = navigation(page);
  await expect(nav).toBeVisible();
  return nav.locator('.nav-label').allInnerTexts();
}

/**
 * Opens a page from wherever the app is, as a person would: across to the other side of the app
 * when it is there, and through "Más" when it is not in the rail or the bar (TM-2054). A PIN's
 * office comes with the server's answer, so the button to it is waited for.
 */
export async function openPlace(page: Page, name: string): Promise<void> {
  const nav = navigation(page);
  await expect(nav).toBeVisible();
  const button = (label: string | RegExp) => nav.getByRole('button', { name: label, exact: true });
  const panel = page.getByRole('dialog', { name: 'Más', exact: true });
  const fromMore = async (label: string) => {
    await button(/^Más/).click();
    await panel.getByRole('button', { name: new RegExp(`^${label}`) }).click();
    await expect(panel).toBeHidden();
  };
  const selling = (await button(/^(Mesas|Caja|Cocina)$/).count()) > 0;
  // An account finds the printers in the office; a tablet, in its point of sale.
  if (name !== 'Impresoras' && POS.includes(name) !== selling) {
    if (selling) await button(/^(Negocio|Volver a administración)$/).click();
    else if ((await button('Punto de venta').count()) > 0) await button('Punto de venta').click();
    else await fromMore('Punto de venta');
    const arrived = button(/^(Mesas|Caja|Cocina)$/).first();
    await (selling ? expect(arrived).toBeHidden() : expect(arrived).toBeVisible());
  }
  if ((await button(name).count()) > 0) await button(name).click();
  else await fromMore(name);
  // The page is downloaded the first time it opens, and moves while it comes in.
  await expect(page.locator('main .module-loading')).toHaveCount(0);
  await animationsEnded(page);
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
