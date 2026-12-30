import { expect, type Page } from '@playwright/test';
import { animationsEnded, navigation, openPlace, signInDemo } from './shell-helpers';

/** Goes to Finanzas; an owner starts there, maybe with a panel of the address already open. */
export async function goFinance(page: Page): Promise<void> {
  const here = navigation(page).getByRole('button', { name: 'Finanzas', exact: true });
  await expect(navigation(page)).toBeVisible();
  if ((await here.count()) > 0 && (await here.getAttribute('aria-current')) === 'page') return;
  await openPlace(page, 'Finanzas');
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

/** The shortcut of the period on screen (#2059). */
export const periodSelect = (page: Page) =>
  page.getByRole('combobox', { name: 'Periodo', exact: true });

export async function pickPeriod(page: Page, name: string): Promise<void> {
  await periodSelect(page).selectOption({ label: name });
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
