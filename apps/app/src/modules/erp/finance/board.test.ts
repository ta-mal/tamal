import type { StatementLines, StatementPeriod } from '@tamal/api-client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Blocks } from './SummaryBoard';
import { gapOf } from './periods';
import { describe, expect, it } from 'vitest';
import {
  compares,
  comparisonNote,
  costDetail,
  costs,
  exactPesos,
  labelStep,
  marginText,
  periodLabels,
  plot,
  saidDifference,
  saidPoints,
} from './board';

// plain numbers stand for the API's branded centavos
const lines = (o: Record<string, unknown> = {}): StatementLines =>
  ({
    net_sales: 18_450_000,
    cost_of_goods: 6_280_000,
    waste_value: 86_000,
    inventory_shortage: 0,
    gross_profit: 12_084_000,
    expenses_by_category: [
      { category_id: 'rent', name: 'Renta', amount: 851_662 },
      { category_id: 'fix', name: 'Mantenimiento', amount: 120_000 },
    ],
    expenses: 971_662,
    payroll: 2_850_000,
    card_fees: 310_000,
    card_fees_by_terminal: [],
    net_profit: 7_952_338,
    net_margin_pct: '43.1021',
    ...o,
  }) as unknown as StatementLines;
const period = (start: string, end: string, o: Record<string, unknown> = {}): StatementPeriod =>
  ({ start, end, lines: lines(o), quality: { missing_es: [] } }) as unknown as StatementPeriod;
const whole = (texts: (string | null)[]) =>
  texts.reduce((sum, t) => sum + parseInt(t ?? '', 10), 0);

describe('costs', () => {
  it('are what the statement takes from the sales, to the centavo', () => {
    const l = lines();
    const { total, parts } = costs(l);
    expect(parts.map((p) => [p.key, p.value])).toEqual([
      ['supplies', 6_366_000],
      ['payroll', 2_850_000],
      ['expenses', 971_662],
      ['fees', 310_000],
    ]);
    expect(parts.reduce((sum, p) => sum + p.value, 0)).toBe(total);
    expect(total).toBe(l.net_sales - l.net_profit);
    expect(whole(parts.map((p) => p.share))).toBe(100);
  });

  it('count what the inventory lacked with the supplies', () => {
    expect(costs(lines({ inventory_shortage: 4_000 })).parts[0]?.value).toBe(6_370_000);
  });

  it('say "<1%" for a cost under one percent, never 0%, and no other says 100%', () => {
    const { parts } = costs(lines({ card_fees: 1, payroll: 0, expenses: 0 }));
    expect(parts.map((p) => p.share)).toEqual(['99%', '0%', '0%', '<1%']);
  });

  it('a cost below zero (the counts found more) leaves nothing to divide', () => {
    const l = lines({ cost_of_goods: 0, waste_value: 0, inventory_shortage: -50_000 });
    const { total, parts, divides } = costs(l);
    expect(parts[0]?.value).toBe(-50_000);
    expect(total).toBe(-50_000 + 2_850_000 + 971_662 + 310_000);
    expect(divides).toBe(false);
    expect(parts.every((p) => p.share === null)).toBe(true);
  });

  it('without costs there is no share either', () => {
    const none = lines({ cost_of_goods: 0, waste_value: 0, payroll: 0, expenses: 0, card_fees: 0 });
    expect(costs(none)).toMatchObject({ total: 0, divides: false });
    expect(costs(none).parts.map((p) => p.share)).toEqual([null, null, null, null]);
  });
});

describe('costDetail', () => {
  const total = period('2026-11-30', '2026-12-01');
  const days = [
    period('2026-11-30', '2026-11-30', { payroll: 1_300_000, card_fees: 140_000 }),
    period('2026-12-01', '2026-12-01', { payroll: 1_550_000, card_fees: 170_000 }),
  ];
  const detail = (key: Parameters<typeof costDetail>[0], t = total) =>
    costDetail(key, t, days, 'day', '2026-12-02').map((r) => [r.label, r.value]);

  it('says what each cost is made of, and it adds up', () => {
    expect(detail('supplies')).toEqual([
      ['Costo de insumos', 6_280_000],
      ['Merma', 86_000],
    ]);
    expect(detail('expenses')).toEqual([
      ['Renta', 851_662],
      ['Mantenimiento', 120_000],
    ]);
  });
  it('the inventory has its line when a count moved it, named by its side', () => {
    const with_ = (n: number) => period('2026-11-30', '2026-12-01', { inventory_shortage: n });
    expect(detail('supplies', with_(700))[2]).toEqual(['Faltantes de inventario', 700]);
    expect(detail('supplies', with_(-700))[2]).toEqual(['Sobrante de inventario', -700]);
  });
  it('payroll, and card fees with no named terminal, go by the periods of the chart', () => {
    expect(detail('payroll')).toEqual([
      ['Lun 30', 1_300_000],
      ['Mar 1', 1_550_000],
    ]);
    expect(detail('fees')).toEqual([
      ['Lun 30', 140_000],
      ['Mar 1', 170_000],
    ]);
  });
  it('one period alone has nothing more to say than its total', () => {
    expect(costDetail('payroll', total, days.slice(0, 1), 'day', '2026-12-02')).toEqual([]);
  });
  it('card fees go by terminal when there are any', () => {
    const named = period('2026-11-30', '2026-12-01', {
      card_fees_by_terminal: [
        { terminal_id: null, name: null, fee_pct: '3.5', charged: 5_000_000, fee: 110_000 },
        { terminal_id: 't', name: 'Banorte', fee_pct: '3.4', charged: 7_000_000, fee: 200_000 },
      ],
    });
    expect(costDetail('fees', named, days, 'day', '2026-12-02')).toMatchObject([
      { label: 'Banorte', value: 200_000, note: ['Cobró $70,000', '3.4% + IVA'] },
      { label: 'Sin terminal', value: 110_000 },
    ]);
  });
});

describe('plot', () => {
  it('stands on zero when nothing was lost', () => {
    const p = plot([
      [100, 40],
      [200, 0],
    ]);
    expect(p.zero).toBe(0);
    expect(p.at(0)).toBe(0);
    expect(p.at(200)).toBeGreaterThan(p.at(100));
    expect(p.at(200)).toBeLessThan(100);
  });
  it('a loss is under the zero line, and still inside', () => {
    const p = plot([
      [100, -300],
      [200, 50],
    ]);
    expect(p.zero).toBeGreaterThan(p.at(-300));
    expect(p.at(-300)).toBeGreaterThan(0);
    expect(p.at(200)).toBeGreaterThan(p.zero);
  });
  it('days of nothing at all do not divide by zero', () => {
    expect(plot([[0, 0]]).at(0)).toBe(0);
  });
  it('days that only lost are all under the line', () => {
    const p = plot([[0, -100]]);
    expect(p.at(-100)).toBeLessThan(p.zero);
    expect(p.zero).toBeLessThan(100);
  });
});

describe('amounts read as a sum', () => {
  it('say their centavos, so what is on screen adds up to the total on screen', () => {
    // in whole pesos: 63,661 + 28,501 + 9,717 + 3,101 is not 104,978
    const l = lines({ cost_of_goods: 6_280_050, payroll: 2_850_050, expenses: 971_650 });
    const { total, parts } = costs({ ...l, card_fees: 310_050 } as StatementLines);
    const read = (text: string) => Math.round(Number(text.replace(/[$,]/g, '')) * 100);
    expect(parts.map((p) => exactPesos(p.value))).toEqual([
      '$63,660.50',
      '$28,500.50',
      '$9,716.50',
      '$3,100.50',
    ]);
    expect(exactPesos(total)).toBe('$104,978');
    expect(parts.reduce((sum, p) => sum + read(exactPesos(p.value)), 0)).toBe(total);
    expect(exactPesos(-150)).toBe('−$1.50');
  });
});

describe('the words of a period', () => {
  const labels = (unit: 'day' | 'week' | 'month', today: string, ...dates: [string, string][]) =>
    periodLabels(
      dates.map(([start, end]) => ({ start, end })),
      unit,
      today,
    );
  it('a day by its weekday, and today as Hoy: it is still going', () => {
    expect(
      labels('day', '2026-12-30', ['2026-12-29', '2026-12-29'], ['2026-12-30', '2026-12-30']),
    ).toEqual(['Mar 29', 'Hoy']);
  });
  it('a week by its dates, so a short one is not read as a fall', () => {
    expect(
      labels(
        'week',
        '2026-12-30',
        ['2026-11-29', '2026-11-29'],
        ['2026-11-30', '2026-12-06'],
        ['2026-12-21', '2026-12-27'],
        ['2026-12-28', '2026-12-30'],
      ),
    ).toEqual(['29 nov', '30 nov–6 dic', '21–27 dic', '28–30 dic']);
  });
  it('a whole month by its name, a part of one by its dates', () => {
    expect(
      labels(
        'month',
        '2026-12-20',
        ['2026-02-15', '2026-02-28'],
        ['2026-11-01', '2026-11-30'],
        ['2026-12-01', '2026-12-20'],
      ),
    ).toEqual(['15–28 feb', 'Nov', '1–20 dic']);
  });
  it('months of two years say which one', () => {
    expect(
      labels(
        'month',
        '2026-12-20',
        ['2025-12-20', '2025-12-31'],
        ['2026-01-01', '2026-01-31'],
        ['2026-12-01', '2026-12-19'],
      ),
    ).toEqual(['20–31 dic 2025', 'Ene 2026', '1–19 dic 2026']);
  });
  it('names as many points as fit without touching', () => {
    expect(labelStep(['Lun 30', 'Hoy'], 246)).toBe(1);
    expect(labelStep(Array<string>(14).fill('Mar 29'), 246)).toBeGreaterThan(2);
    expect(labelStep(Array<string>(12).fill('Nov'), 700)).toBe(1);
  });
  it('the margin is the statement’s own, with its minus; none is a dash, never 0%', () => {
    expect(marginText('43.1021')).toBe('43.1%');
    expect(marginText('-12.3400')).toBe('−12.3%');
    expect(marginText(null)).toBe('—');
    expect(marginText(undefined)).toBe('—');
  });
});

describe('compared with another period', () => {
  function checkChange(
    now: StatementPeriod,
    before: StatementPeriod,
    notice: string | null,
    change: string,
  ) {
    const found = gapOf(now, before);
    expect(comparisonNote(found, now, before, null, '2026-12-30')).toBe(notice);
    const markup = renderToStaticMarkup(
      createElement(Blocks, {
        total: now,
        against: { lines: before.lines, gap: found?.gap ?? null, days: null },
        onAccount: () => undefined,
      }),
    );
    expect(markup).toContain(change);
  }

  it.each([
    [true, false, 'Falta nómina: 28 – 30 dic 2026', 7_900_000, '<b>+$523</b>'],
    [false, true, 'Falta nómina: 21 – 23 dic 2026', 8_000_000, '<b>−$477</b>'],
    [true, true, 'Falta nómina: 28 – 30 dic 2026 y 21 – 23 dic 2026', 7_900_000, '<b>+$523</b>'],
    [false, false, null, 7_900_000, '<b class="tone-good">+$523</b>'],
  ] as const)(
    'keeps the signed change (missing now: %s, before: %s)',
    (here, there, notice, previousProfit, change) => {
      const now = period('2026-12-28', '2026-12-30');
      const before = period('2026-12-21', '2026-12-23', { net_profit: previousProfit });
      if (here) now.quality.missing_es = ['Falta la nómina del 28 de diciembre'];
      if (there) before.quality.missing_es = ['Falta la nómina del 21 al 23 de diciembre'];
      checkChange(now, before, notice, change);
    },
  );
  it('warns about missing payroll and keeps the change neutral even without sales now', () => {
    const now = period('2026-12-28', '2026-12-30', {
      net_sales: 0,
      cost_of_goods: 0,
      waste_value: 0,
      gross_profit: 0,
      expenses: 100_000,
      payroll: 0,
      card_fees: 0,
      net_profit: -100_000,
      net_margin_pct: null,
    });
    const before = period('2026-12-21', '2026-12-23', { net_profit: 7_900_000 });
    now.quality.missing_es = ['Falta la nómina del 28 de diciembre'];
    checkChange(now, before, 'Falta nómina: 28 – 30 dic 2026', '<b>−$80,000</b>');
  });
  it('names both years when both periods lack payroll', () => {
    const now = period('2026-12-28', '2026-12-30');
    const before = period('2025-12-28', '2025-12-30', { net_profit: 7_900_000 });
    now.quality.missing_es = ['Falta la nómina del 28 de diciembre'];
    before.quality.missing_es = ['Falta la nómina del 28 de diciembre'];
    checkChange(now, before, 'Falta nómina: 28 – 30 dic 2026 y 28 – 30 dic 2025', '<b>+$523</b>');
  });
  it('shows only the costs notice when costs are missing now and payroll was missing before', () => {
    const now = period('2026-12-28', '2026-12-30', { cost_of_goods: 0, card_fees: 0 });
    const before = period('2026-12-21', '2026-12-23');
    now.quality.missing_es = [
      'Sin costo de lo vendido ni comisiones del 28 al 30 de diciembre (ventas importadas de Soft Restaurant)',
    ];
    before.quality.missing_es = ['Falta la nómina del 21 al 23 de diciembre'];
    expect(comparisonNote(gapOf(now, before), now, before, null, '2026-12-30')).toBe(
      'Sin costos: 28 – 30 dic 2026',
    );
  });
  it('keeps the day counts beside a payroll warning across years', () => {
    const now = period('2025-12-28', '2026-01-03');
    const before = period('2025-12-01', '2025-12-03');
    now.quality.missing_es = ['Falta la nómina del 1 de enero'];
    expect(comparisonNote(gapOf(now, before), now, before, [7, 3], '2026-12-30')).toBe(
      'Falta nómina: 28 dic 2025 – 3 ene 2026 · 7 contra 3 días',
    );
  });
  it('says since when there is data, alone, and the figures say no difference', () => {
    const now = period('2026-12-01', '2026-12-30');
    const before = period('2026-11-01', '2026-11-30');
    const found = gapOf(now, before, '2026-11-15');
    // no "30 contra 28 días" beside it: nothing is compared
    expect(comparisonNote(found, now, before, [30, 28], '2026-12-30')).toBe(
      'Datos desde el 15 nov',
    );
    for (const gap of ['part-history', 'no-sales'] as const) {
      const markup = renderToStaticMarkup(
        createElement(Blocks, {
          total: now,
          against: { lines: before.lines, gap, days: null },
          onAccount: () => undefined,
        }),
      );
      expect(markup.match(/Antes —/g)).toHaveLength(4);
      expect(markup).not.toMatch(/<b[ >]|Sin datos/);
    }
  });
  it.each([
    // now, before, since, today
    ['2026-12-01', '2025-12-01', '2026-11-15', '2026-12-30', '15 nov 2026'],
    ['2026-12-01', '2025-11-01', '2025-11-15', '2026-12-30', '15 nov 2025'],
    ['2025-12-01', '2025-11-01', '2025-11-15', '2026-12-30', '15 nov 2025'],
    ['2027-01-01', '2026-12-01', '2026-12-10', '2027-01-20', '10 dic 2026'],
    ['2026-12-01', '2026-11-01', '2026-11-15', '2026-12-30', '15 nov'],
  ])('says the year unless everything is of this one: %s, %s', (now, before, since, today, day) => {
    const at = (start: string) => period(start, start);
    expect(
      comparisonNote(
        { gap: 'part-history', side: 'before', since },
        at(now),
        at(before),
        null,
        today,
      ),
    ).toBe(`Datos desde el ${day}`);
  });
  it('says the difference in whole pesos with its sign, and "Igual" when there is none', () => {
    expect(saidDifference(18_450_000, 17_120_000, null)).toBe('+$13,300');
    expect(saidDifference(100_000, 150_000, null)).toBe('−$500');
    expect(saidDifference(100_010, 100_000, null)).toBe('Igual');
  });
  it('goes per day between a month of 28 and one of 31', () => {
    // $2,800 in 28 days is $100 a day; $3,410 in 31 is $110
    expect(saidDifference(280_000, 341_000, [28, 31])).toBe('−$10');
  });
  it('says the margin in points, between the two as they are read', () => {
    expect(saidPoints('43.1021', '46.1')).toBe('−3.0 puntos');
    expect(saidPoints('43.1021', '43.1400')).toBe('Igual');
    expect(saidPoints('43.1', null)).toBeNull();
  });
  it('without the costs only the sales have a figure to compare with', () => {
    const against = (gap: 'no-data' | 'part-costs' | null) => ({ lines: null, gap, days: null });
    expect(compares(against('part-costs'), true)).toBe(true);
    expect(compares(against('part-costs'), false)).toBe(false);
    expect(compares(against('no-data'), true)).toBe(false);
    expect(compares(against(null), false)).toBe(true);
  });
});
