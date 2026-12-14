import {
  centavos,
  decimal,
  type StockItem,
  type StockMovement,
  type StorageArea,
} from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import {
  formatDelta,
  formatQty,
  groupStock,
  isLow,
  needsHint,
  sortMovements,
  sumQty,
  totalValue,
} from './stock';

const item = (over: Partial<StockItem> & { ingredient_id: string; name: string }): StockItem => ({
  base_unit: 'g',
  on_hand: decimal('1000'),
  status: 'ok',
  storage_area_id: null,
  min_qty: null,
  max_qty: null,
  unit_cost: null,
  value: null,
  last_counted_at: null,
  ...over,
});

const area = (id: string, name: string, sort_order: number): StorageArea => ({
  id,
  location_id: 'loc',
  name,
  kind: 'kitchen',
  sort_order,
  is_active: true,
  version: 1,
});

describe('formatQty', () => {
  it('shows grams under a kilo and kilos from a kilo, exactly', () => {
    expect(formatQty('650', 'g')).toBe('650 g');
    expect(formatQty('1000', 'g')).toBe('1 kg');
    expect(formatQty('12400', 'g')).toBe('12.4 kg');
    expect(formatQty('1234567', 'g')).toBe('1,234.57 kg');
  });
  it('does the same for millilitres and litres', () => {
    expect(formatQty('999.5', 'ml')).toBe('999.5 ml');
    expect(formatQty('6000', 'ml')).toBe('6 l');
  });
  it('keeps pieces as pieces', () => {
    expect(formatQty('131', 'pza')).toBe('131 pza');
    expect(formatQty('1.5', 'pza')).toBe('1.5 pza');
  });
  it('keeps the sign of a negative and rounds away from zero at the half', () => {
    expect(formatQty('-300', 'g')).toBe('-300 g');
    expect(formatQty('-1500', 'g')).toBe('-1.5 kg');
    expect(formatQty('0.005', 'pza')).toBe('0.01 pza');
    expect(formatQty('-0.005', 'pza')).toBe('-0.01 pza');
    expect(formatQty('0', 'g')).toBe('0 g');
  });
  it('shows a number it cannot read as it came, never a made-up one', () => {
    expect(formatQty('abc', 'g')).toBe('abc g');
  });
});

describe('formatDelta', () => {
  it('puts a sign on every movement', () => {
    expect(formatDelta('2500', 'g')).toBe('+2.5 kg');
    expect(formatDelta('-300', 'g')).toBe('-300 g');
    expect(formatDelta('0', 'g')).toBe('0 g');
  });
  it('never signs a movement that rounds to nothing', () => {
    expect(formatDelta('-0.004', 'g')).toBe('0 g');
    expect(formatDelta('0.004', 'g')).toBe('0 g');
  });
});

describe('formatQty rounding at the unit edge', () => {
  it('switches to kilos when the rounded grams reach 1,000', () => {
    expect(formatQty('999.996', 'g')).toBe('1 kg');
    expect(formatQty('-999.996', 'ml')).toBe('-1 l');
    expect(formatQty('999.99', 'g')).toBe('999.99 g');
  });
});

describe('sumQty', () => {
  it('adds decimal strings exactly, as the ledger does', () => {
    expect(sumQty(['0.1', '0.2'])).toBe('0.3');
    expect(sumQty(['-505.401248', '1000', '-1000'])).toBe('-505.401248');
    expect(sumQty([])).toBe('0');
  });
  it('gives null when one of them is not a quantity', () => {
    expect(sumQty(['1', 'x'])).toBeNull();
  });
});

describe('isLow and needsHint', () => {
  it('counts below the minimum and below zero as low, nothing else', () => {
    expect(isLow('below_min')).toBe(true);
    expect(isLow('negative')).toBe(true);
    expect(isLow('ok')).toBe(false);
    expect(isLow('no_level')).toBe(false);
  });
  it('explains only negative stock', () => {
    expect(needsHint('negative')).toBe(true);
    expect(needsHint('below_min')).toBe(false);
  });
});

describe('groupStock', () => {
  const areas = [area('b', 'Bodega', 3), area('c', 'Cocina', 1)];
  const rows = [
    item({ ingredient_id: '1', name: 'Sal', storage_area_id: 'b' }),
    item({ ingredient_id: '2', name: 'Aguacate', storage_area_id: 'c', status: 'below_min' }),
    item({ ingredient_id: '3', name: 'Cebolla', storage_area_id: 'c' }),
    item({ ingredient_id: '4', name: 'Piña', storage_area_id: 'c', status: 'negative' }),
    item({ ingredient_id: '5', name: 'Vasos', storage_area_id: null }),
    item({ ingredient_id: '6', name: 'Fantasma', storage_area_id: 'gone' }),
  ];

  it('groups by storage area in the area order, names inside, and the unplaced last', () => {
    const groups = groupStock(rows, areas, 'all');
    expect(groups.map((g) => g.name)).toEqual(['Cocina', 'Bodega', null]);
    expect(groups[0]?.rows.map((r) => r.name)).toEqual(['Aguacate', 'Cebolla', 'Piña']);
    // An area the screen does not know (archived) is not lost: its rows go with the unplaced.
    expect(groups[2]?.rows.map((r) => r.name)).toEqual(['Fantasma', 'Vasos']);
  });

  it('with the low filter keeps below minimum and negative, and drops empty areas', () => {
    const groups = groupStock(rows, areas, 'low');
    expect(groups.map((g) => g.name)).toEqual(['Cocina']);
    expect(groups[0]?.rows.map((r) => r.name)).toEqual(['Aguacate', 'Piña']);
  });

  it('gives each group its value, null when no row has one', () => {
    const priced = [
      item({ ingredient_id: '1', name: 'A', storage_area_id: 'c', value: centavos(1050) }),
      item({ ingredient_id: '2', name: 'B', storage_area_id: 'c', value: centavos(-250) }),
    ];
    expect(groupStock(priced, areas, 'all')[0]?.value).toBe(800);
    expect(groupStock(rows, areas, 'all')[0]?.value).toBeNull();
  });
});

describe('totalValue', () => {
  it('adds centavos as integers and is null for a caller who sees no costs', () => {
    expect(
      totalValue([
        item({ ingredient_id: '1', name: 'A', value: centavos(10) }),
        item({ ingredient_id: '2', name: 'B', value: centavos(5) }),
      ]),
    ).toBe(15);
    expect(totalValue([item({ ingredient_id: '1', name: 'A' })])).toBeNull();
    expect(totalValue([])).toBeNull();
  });
});

describe('sortMovements', () => {
  const m = (id: string, occurred_at: string): StockMovement =>
    ({ id, occurred_at }) as StockMovement;
  it('puts the newest first and breaks a tie by id so the order never jumps', () => {
    const sorted = sortMovements([
      m('a', '2026-12-01T10:00:00Z'),
      m('c', '2026-12-03T10:00:00Z'),
      m('b', '2026-12-03T10:00:00Z'),
    ]);
    expect(sorted.map((x) => x.id)).toEqual(['b', 'c', 'a']);
  });
});
