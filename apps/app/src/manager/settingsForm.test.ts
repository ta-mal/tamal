import { describe, expect, it } from 'vitest';
import { decimal, type TenantSettings } from '@tamal/api-client';
import {
  cleanReasons,
  isStored,
  mergeTyped,
  onlyRecolored,
  parseTips,
  reasonCode,
  sameTyped,
  typedFrom,
  updateFrom,
} from './settingsForm';

describe('parseTips', () => {
  it('reads percentages separated by commas or spaces', () => {
    expect(parseTips('10, 15, 20')).toEqual(['10', '15', '20']);
    expect(parseTips('10 15,  12.5')).toEqual(['10', '15', '12.5']);
  });
  it('refuses nothing, a number out of range, more than 10, or words', () => {
    expect(parseTips('')).toBeNull();
    expect(parseTips(' , ')).toBeNull();
    expect(parseTips('10, 101')).toBeNull();
    expect(parseTips('-5')).toBeNull();
    expect(parseTips('diez')).toBeNull();
    expect(parseTips('1,2,3,4,5,6,7,8,9,10,11')).toBeNull();
    expect(parseTips('12.34567')).toBeNull();
  });
  it('writes 0 and 100 and drops repeats', () => {
    expect(parseTips('0, 100, 10, 10')).toEqual(['0', '100', '10']);
    expect(parseTips('010, 15.50')).toEqual(['10', '15.5']);
  });
});

describe('reasonCode', () => {
  it('makes a lowercase code of letters, digits and underscores', () => {
    expect(reasonCode('Error del mesero', [])).toBe('error_del_mesero');
    expect(reasonCode('  Cortesía  de la casa! ', [])).toBe('cortesia_de_la_casa');
  });
  it('never repeats a code in the list', () => {
    expect(reasonCode('Cortesía', ['cortesia'])).toBe('cortesia_2');
    expect(reasonCode('Cortesía', ['cortesia', 'cortesia_2'])).toBe('cortesia_3');
  });
  it('has a code even for a label with no letters', () => {
    expect(reasonCode('¡¡¡', [])).toBe('motivo');
  });
  it('stays within 60 characters', () => {
    expect(reasonCode('a'.repeat(100), []).length).toBeLessThanOrEqual(60);
    expect(reasonCode('a'.repeat(100), ['a'.repeat(60)]).length).toBeLessThanOrEqual(60);
  });
});

describe('cleanReasons', () => {
  it('drops blank rows, trims labels and gives new rows a code', () => {
    const rows = [
      { code: 'waiter_error', label_es: 'Error del mesero ' },
      { code: '', label_es: '   ' },
      { code: '', label_es: 'Se cayó' },
      { code: '', label_es: 'Se cayó' },
    ];
    expect(cleanReasons(rows)).toEqual([
      { code: 'waiter_error', label_es: 'Error del mesero' },
      { code: 'se_cayo', label_es: 'Se cayó' },
      { code: 'se_cayo_2', label_es: 'Se cayó' },
    ]);
  });
  it('keeps the code a saved reason already has, even when its label changes', () => {
    expect(cleanReasons([{ code: 'cortesia', label_es: 'Cortesía del chef' }])).toEqual([
      { code: 'cortesia', label_es: 'Cortesía del chef' },
    ]);
  });
});

const CURRENT: TenantSettings = {
  default_tax_rate: decimal('0.16'),
  target_food_cost_pct: decimal('30'),
  card_fee_pct: decimal('3.6'),
  tip_presets_pct: [decimal('10'), decimal('15'), decimal('20')],
  variance_tolerance_pct: decimal('5'),
  void_reasons: [{ code: 'a', label_es: 'A' }],
  discount_reasons: [{ code: 'b', label_es: 'B' }],
  cash_movement_reasons: [{ code: 'c', label_es: 'C' }],
  waste_reasons: [{ code: 'd', label_es: 'D' }],
  chart_colors: {
    supplies: 'naranja',
    payroll: 'lila',
    expenses: 'celeste',
    fixed_costs: 'amarillo',
    commissions: 'rosa',
    dish_cost: 'naranja',
  },
  version: 4,
};

describe('updateFrom', () => {
  it('sends the whole document and the version it was read at', () => {
    const body = updateFrom(CURRENT, {
      rate: '0.08',
      tips: ['5'],
      voidReasons: [{ code: 'x', label_es: 'X' }],
      discountReasons: [{ code: 'y', label_es: 'Y' }],
    });
    expect(body).toEqual({
      default_tax_rate: decimal('0.08'),
      tip_presets_pct: [decimal('5')],
      void_reasons: [{ code: 'x', label_es: 'X' }],
      discount_reasons: [{ code: 'y', label_es: 'Y' }],
      cash_movement_reasons: CURRENT.cash_movement_reasons,
      waste_reasons: CURRENT.waste_reasons,
      version: 4,
    });
  });
});

describe('onlyRecolored', () => {
  const now = {
    ...CURRENT,
    chart_colors: { ...CURRENT.chart_colors, payroll: 'gris' as const },
    version: 6,
  };
  it('is true when nothing but the colours changed', () => {
    expect(onlyRecolored(CURRENT, now)).toBe(true);
  });
  it('is false when something the form sends changed too', () => {
    expect(onlyRecolored(CURRENT, { ...now, tip_presets_pct: [decimal('12')] })).toBe(false);
  });
});

describe('mergeTyped', () => {
  const was = typedFrom(CURRENT);
  it('keeps what was typed and takes the rest from the server', () => {
    const typed = { ...was, tips: '7' };
    const now = { ...was, rate: '0.08' };
    expect(mergeTyped(was, typed, now)).toEqual({
      form: { ...was, tips: '7', rate: '0.08' },
      both: [],
    });
  });
  it('names what changed on the two sides, unless they agree', () => {
    const typed = { ...was, tips: '7', rate: '0.08' };
    const now = { ...was, tips: '9', rate: '0.08' };
    expect(mergeTyped(was, typed, now)).toEqual({ form: typed, both: ['tips'] });
  });
});

describe('isStored', () => {
  const form = {
    rate: CURRENT.default_tax_rate,
    tips: CURRENT.tip_presets_pct.map((t) => `${t}.0`),
    voidReasons: CURRENT.void_reasons,
    discountReasons: CURRENT.discount_reasons,
  };
  it('compares the numbers, not how they are written', () => {
    expect(isStored(CURRENT, form)).toBe(true);
    expect(isStored(CURRENT, { ...form, rate: '0.01' })).toBe(false);
    expect(isStored(CURRENT, { ...form, voidReasons: [] })).toBe(false);
  });
});

describe('sameTyped', () => {
  const was = typedFrom(CURRENT);
  const voids = (...rows: [string, string][]) => ({
    ...was,
    voids: rows.map(([code, label_es]) => ({ code, label_es })),
  });
  it('a new reason left blank, and spaces, are not a change', () => {
    expect(sameTyped(voids(['a', 'A '], ['', '  ']), was)).toBe(true);
    expect(sameTyped({ ...was, tips: '10,15  20' }, was)).toBe(true);
  });
  it('a reason emptied, taken away or added is', () => {
    expect(sameTyped(voids(['a', '']), was)).toBe(false);
    expect(sameTyped(voids(), was)).toBe(false);
    expect(sameTyped(voids(['a', 'A'], ['', 'Nuevo']), was)).toBe(false);
  });
});
