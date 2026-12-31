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
  data_since?: string | null;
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

/** What leaves the cards of `selector`. */
export const outsideOf = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((cards) =>
    cards.flatMap((card) => {
      const box = card.getBoundingClientRect();
      return [...card.querySelectorAll('*')]
        .filter((e) => {
          const b = e.getBoundingClientRect();
          if (b.width === 0 || e.closest('.sr-only') !== null) return false;
          // the row that unfolds has room for the ring of the focus
          const over = card.matches('.date-row') ? 4.5 : 0.5;
          return b.left < box.left - over || b.right > box.right + over;
        })
        .map((e) => `${e.tagName}.${e.getAttribute('class') ?? ''}: ${e.textContent}`);
    }),
  );

/** A select of the row of dates with an option, or a date, that does not fit in it. */
export const cutFields = (page: Page) =>
  page.locator('.date-row :is(select, input)').evaluateAll((fields) =>
    fields.flatMap((f) => {
      const style = getComputedStyle(f);
      const pen = document.createElement('canvas').getContext('2d');
      if (pen === null) return ['no canvas'];
      pen.font = style.font;
      // the calendar and the air between day, month and year; at 320 the calendar is not drawn
      const icon = f instanceof HTMLSelectElement ? 0 : window.innerWidth < 340 ? 10 : 30;
      const room =
        f.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight);
      const texts =
        f instanceof HTMLSelectElement ? [...f.options].map((o) => o.text) : ['30/12/2026'];
      return texts.flatMap((text) => {
        const spacing = (Number.parseFloat(style.letterSpacing) || 0) * text.length;
        return pen.measureText(text).width + spacing + icon > room + 1
          ? [`${text}: ${pen.measureText(text).width + spacing + icon} in ${room}`]
          : [];
      });
    }),
  );

/** How many lines the row of dates takes with letters 3 % wider, as Linux draws them. */
export const wideRowLines = (page: Page) =>
  page.locator('.date-row').evaluate((row) => {
    const all = [...row.querySelectorAll<HTMLElement>('select, input, button, span')];
    const sizes = all.map((e) => Number.parseFloat(getComputedStyle(e).fontSize));
    all.forEach((e, i) => {
      e.style.fontSize = `${(sizes[i] ?? 0) * 1.03}px`;
    });
    const tops = [
      ...row.querySelectorAll(
        ':scope > .date-row-side, .date-row-toggle, .date-row-end, :scope > .date-row-side > *',
      ),
    ].map((e) => e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2);
    all.forEach((e) => {
      e.style.fontSize = '';
    });
    return new Set(tops.map((t) => Math.round(t / 8))).size;
  });
