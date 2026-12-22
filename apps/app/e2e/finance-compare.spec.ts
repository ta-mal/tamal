import { expect, type Page, test } from '@playwright/test';
import { navigation, signInDemo } from './shell-helpers';

/** Finanzas: any period against any other (#1373), with the mock API. Read only. */
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
});

async function openFinance(page: Page, query = ''): Promise<void> {
  await signInDemo(page, 'dueño');
  const direct = navigation(page).getByRole('button', { name: 'Finanzas', exact: true });
  if ((await direct.count()) > 0) await direct.click();
  else {
    await navigation(page).getByRole('button', { name: 'Más' }).click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: /^Finanzas/ })
      .click();
  }
  await expect(page.getByTestId('profit')).toBeVisible();
  if (query !== '') {
    await page.goto(`${page.url().split('?')[0] ?? ''}?${query}`);
  }
}

const flat = (texts: string[]) => texts.map((t) => t.replace(/\s+/g, ' ').trim());

// Characterization: the default view (Semana, Periodo anterior) says what it said before #1373.
test('the default view keeps its figures and words', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFinance(page);
  const hero =
    'Utilidad de operación · lun 30 nov – mar 1 dic $79,523 43.1% de tus ventas · +$523 contra la semana pasada';
  await expect(page.locator('.finance-figure')).toHaveCount(4);
  expect(flat(await page.locator('.finance-hero').allInnerTexts())).toEqual([hero]);
  expect(flat(await page.locator('.finance-figure').allInnerTexts())).toEqual([
    'Ventas netas $184,500 ▲ subió 7.8% antes $171,200 · sin IVA',
    'Ticket promedio $141 ▲ subió 1.9% antes $138 · 1,312 cuentas',
    'Margen bruto 65.5% ▼ bajó 1.1 pts · Revisa antes 66.6%',
    'Costo primo 50.0% ▲ subió 2.7 pts lo normal: 55–65%',
  ]);
  await page.getByRole('tab', { name: 'Desglose' }).click();
  await expect(page.getByTestId('breakdown')).toBeVisible();
  expect(flat(await page.locator('.finance-hero').allInnerTexts())).toEqual([
    `${hero} Cómo se reparten tus ventas Insumos y merma 34.5% Nómina 15.4% Gastos 5.3% Comisiones 1.7% Utilidad 43.1%`,
  ]);
  expect(flat(await page.getByTestId('breakdown').locator('tr').allInnerTexts())).toEqual([
    'Concepto Esta semana % de ventas Semana pasada Efecto en utilidad',
    'Ventas netas · sin IVA $184,500 100.0% $171,200 +$13,300',
    'Costo de insumos $62,800 34.0% $56,500 −$6,300',
    'Merma $860 0.5% $720 −$140',
    'Utilidad bruta · ventas − insumos − merma $120,840 65.5% $113,980 +$6,860',
    'Nómina $28,500 15.4% $23,780 −$4,720',
    '▸ Gastos fijos · renta, luz, agua y gas $8,517 4.6% $8,517 $0',
    '▸ Gastos variables · mantenimiento $1,200 0.7% $383 −$817',
    'Comisiones de tarjeta $3,100 1.7% $2,300 −$800',
    'Utilidad de operación · antes de impuestos $79,523 43.1% $79,000 +$523',
  ]);
});
