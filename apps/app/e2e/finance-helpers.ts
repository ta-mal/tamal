import { expect, type Page } from '@playwright/test';

/** The "Ver" pill of Finanzas (#1373); its name says the period on screen ("Ver Semana"). */
export const viewPill = (page: Page) => page.getByRole('button', { name: /^Ver (?!comparación)/ });

/** Opens the panel from "Ver", picks the period and applies it. */
export async function pickPeriod(page: Page, name: string): Promise<void> {
  await viewPill(page).click();
  const panel = page.getByRole('dialog', { name: 'Periodo' });
  await panel.getByRole('button', { name, exact: true }).click();
  await panel.getByRole('button', { name: 'Ver comparación' }).click();
  await expect(panel).toHaveCount(0);
}
