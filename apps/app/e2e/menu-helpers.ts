import { expect, type Locator, type Page } from '@playwright/test';
import { animationsEnded, navigation, signInDemo } from './shell-helpers';

/** The dishes of the menu, as the back office shows them. */
export const carta = (page: Page): Locator =>
  page.getByRole('group', { name: 'Platillos del menú' });

/** Goes to Menú from wherever the back office is. The one place that knows the way. */
export async function goToMenu(page: Page): Promise<void> {
  const direct = navigation(page).getByRole('button', { name: 'Menú' });
  if ((await direct.count()) > 0) {
    await direct.click();
  } else {
    // A phone keeps it under "Más".
    await navigation(page).getByRole('button', { name: 'Más' }).click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: /^Menú/ })
      .click();
  }
  await expect(carta(page)).toBeVisible();
}

export async function openMenu(page: Page, who: 'gerente' | 'dueño' = 'gerente'): Promise<void> {
  await signInDemo(page, who);
  await goToMenu(page);
}

/** A tab of Menú: "Platillos", "Modificadores" or "Categorías". */
export async function openTab(page: Page, name: string): Promise<void> {
  await page.getByRole('tab', { name, exact: true }).click();
  await animationsEnded(page);
}

/** A dish's row. "Sope 1a2b" also names "Sope 1a2b (copia)": a copy is asked for by its own name. */
export function dishRow(page: Page, name: string): Locator {
  const rows = carta(page).getByRole('button', { name: new RegExp(`^${escaped(name)}`) });
  return name.includes('(copia)') ? rows : rows.filter({ hasNotText: '(copia)' });
}
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The panel over the menu, with a dish or a new one in it. */
export const dishPanel = (page: Page): Locator => page.getByRole('dialog');

/** Opens a dish's panel and waits until it is still. */
export async function openDish(page: Page, name: string): Promise<void> {
  await expect(dishPanel(page)).toHaveCount(0);
  await dishRow(page, name).click();
  await expect(dishPanel(page).getByRole('heading', { name, exact: true })).toBeVisible();
  await animationsEnded(page);
}

export async function newDish(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Nuevo platillo/ }).click();
  await expect(page.getByLabel('Nombre', { exact: true })).toBeFocused();
  await animationsEnded(page);
}

export async function fillDish(page: Page, name: string, price: string): Promise<void> {
  await page.getByLabel('Nombre', { exact: true }).fill(name);
  await page.getByLabel('Categoría', { exact: true }).selectOption({ index: 1 });
  await page.getByLabel('Precio con IVA').fill(price);
}

/** What the app says after a save, in the corner. */
export async function said(page: Page, text: string): Promise<void> {
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: text }).first()).toBeVisible();
}

export async function createDish(page: Page, name: string, price: string): Promise<void> {
  await newDish(page);
  await fillDish(page, name, price);
  await page.getByRole('button', { name: 'Crear platillo' }).click();
  await said(page, `“${name}” quedó en el menú.`);
  await expect(dishPanel(page)).toHaveCount(0);
}
