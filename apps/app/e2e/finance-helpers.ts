import { expect, type Page } from '@playwright/test';
import { animationsEnded, navigation, signInDemo } from './shell-helpers';

/** The one place that knows how to reach Finanzas from the navigation. */
export async function goFinance(page: Page): Promise<void> {
  await expect(navigation(page)).toBeVisible();
  const direct = navigation(page).getByRole('button', { name: 'Finanzas', exact: true });
  if ((await direct.count()) > 0) {
    await direct.click();
    return;
  }
  await navigation(page).getByRole('button', { name: 'Más' }).click();
  await page
    .getByRole('dialog', { name: 'Más secciones' })
    .getByRole('button', { name: /^Finanzas/ })
    .click();
}

/** Signs in as the owner and opens Finanzas on its figures. */
export async function openSummary(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  await goFinance(page);
  await expect(page.getByTestId('profit')).toBeVisible();
}

/** The full account, from the profit; its panel at rest. */
export async function openAccount(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Cuenta completa$/ }).click();
  await expect(page.getByTestId('breakdown')).toBeVisible();
  await animationsEnded(page);
}

/** The "Ver" pill of Finanzas (#1373); its name says the period on screen ("Ver Semana"). */
export const viewPill = (page: Page) => page.getByRole('button', { name: /^Ver / });

/** Opens the panel from "Ver", picks the period and applies it. */
export async function pickPeriod(page: Page, name: string): Promise<void> {
  await viewPill(page).click();
  const panel = page.getByRole('dialog', { name: 'Periodo' });
  await panel.getByRole('button', { name, exact: true }).click();
  await panel.getByRole('button', { name: 'Aplicar' }).click();
  await expect(panel).toHaveCount(0);
}

interface Lines {
  [line: string]: unknown;
  net_sales: number;
  cost_of_goods: number;
  waste_value: number;
  payroll: number;
  expenses: number;
  card_fees: number;
  net_profit: number;
  net_margin_pct: string | null;
}
export interface Statement {
  periods: { start: string; end: string; lines: Lines }[];
  total: { lines: Lines; quality: { missing_es: string[] } };
}
/** The mock's income statement with something else in it. */
export const changeStatement = (page: Page, change: (body: Statement) => void) =>
  page.route('**/v1/finance/income-statement?*', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Statement;
    change(body);
    await route.fulfill({ response, json: body });
  });

export const pageOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
