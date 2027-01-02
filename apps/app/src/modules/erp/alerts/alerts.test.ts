import type { Alert } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { alertsAt, dishesOf, opens, pendingIn, tell } from './alerts';

const alert = (kind: Alert['kind'], data: unknown, more: Partial<Alert> = {}): Alert =>
  ({
    id: kind,
    kind,
    status: 'open',
    location_id: 'centro',
    subject_id: 'x',
    title_es: 'no se lee',
    body_es: 'no se lee',
    data,
    ...more,
  }) as Alert;

const low = alert('low_stock', {
  name: 'Aguacate',
  base_unit: 'g',
  on_hand: '-500',
  min_qty: '4000',
});
const dish = (n: number) => ({ menu_item_id: String(n), name: `Taco ${n} (orden de 3)` });
const price = (dishes: number) =>
  alert(
    'price_increase',
    {
      name: 'Bistec',
      base_unit: 'g',
      old_unit_price: '0.1',
      new_unit_price: '0.1255',
      change_pct: '25.5',
      dishes: Array.from({ length: dishes }, (_, n) => dish(n + 1)),
    },
    { location_id: null },
  );
const count = alert('inventory_variance', {
  closed_at: '2026-12-20T10:59:00Z', // 4:59 in Mexico City: still the 19th
  missing_value: 42060,
  missing: [
    { ingredient_id: 'a', name: 'Bistec de res de la carnicería de la esquina', value: 42000 },
    { ingredient_id: 'b', name: 'Sal', value: 60 },
  ],
});
const margin = (pct: string, suggested: number | null = 12950) =>
  alert('margin_breach', {
    name: 'Torta',
    food_cost_pct: pct,
    target_food_cost_pct: '32',
    suggested_price: suggested,
  });

describe('the words of an alert come from its figures (#212)', () => {
  it('says what ran low, below zero too', () => {
    expect(tell(low)).toMatchObject({
      title: 'Aguacate',
      lead: 'Hay −500 g. Tu mínimo es 4 kg.',
      more: '',
    });
  });

  it('never says the same amount twice', () => {
    const lead = (base_unit: string, on_hand: string, min_qty: string) =>
      tell(alert('low_stock', { name: 'Arroz', base_unit, on_hand, min_qty })).lead;
    expect(lead('g', '9998', '10000')).toBe('Hay 9,998 g. Tu mínimo es 10,000 g.');
    expect(lead('ml', '999.8', '1000')).toBe('Hay 999.8 ml. Tu mínimo es 1,000 ml.');
    expect(lead('pza', '4.98', '5')).toBe('Hay 4.98 pza. Tu mínimo es 5 pza.');
  });

  it('lists the dishes that use what ran low, when the server says them (TM-2289)', () => {
    const lows = (dishes?: unknown) =>
      alert('low_stock', {
        name: 'Aguacate',
        base_unit: 'g',
        on_hand: '700',
        min_qty: '3000',
        dishes,
      });
    const told = tell(lows([dish(1), dish(2)]));
    expect(told.list?.title).toBe('Platillos que lo llevan');
    expect(told.list?.rows.map((r) => r.id)).toEqual(['1', '2']);
    expect(dishesOf(lows([dish(1), dish(2)]))).toEqual([
      { id: '1', name: 'Taco 1 (orden de 3)' },
      { id: '2', name: 'Taco 2 (orden de 3)' },
    ]);
    // none, an empty list, or a server that does not send it yet: no list, no dishes
    for (const none of [undefined, []]) {
      expect(tell(lows(none)).list).toBeNull();
      expect(dishesOf(lows(none))).toEqual([]);
    }
    expect(dishesOf(price(2))).toEqual([]); // only what ran low offers to take dishes off sale
  });

  it('says a price that rose and the dishes that use it', () => {
    expect(tell(price(1)).lead).toBe('De $100.00 a $125.50 por kg, 26% más.');
    expect(tell(price(0))).toMatchObject({ more: '', list: null });
    expect(tell(price(1)).more).toBe('Lo lleva Taco 1.');
    expect(tell(price(4)).more).toBe('Lo llevan Taco 1, Taco 2, Taco 3 y Taco 4.');
    expect(tell(price(5)).more).toBe('Lo llevan Taco 1, Taco 2, Taco 3 y 2 más.');
    expect(tell(price(5)).list?.rows).toHaveLength(5);
  });

  it('says what was missing in a count and names the biggest', () => {
    const told = tell(count);
    expect(told.title).toBe('Conteo del 19 dic');
    expect(told.lead).toBe(
      'Faltaron $420.60, sobre todo Bistec de res de la carnicería de la es….',
    );
    expect(told.list?.rows.map((r) => r.money)).toEqual(['$420.00', '$0.60']);
  });

  it('says a margin under its goal, never as on it', () => {
    expect(tell(margin('38.04'))).toMatchObject({
      lead: 'Deja 62%. Tu meta es 68%.',
      more: 'Con un precio de $129.50 llega a su meta.',
    });
    expect(tell(margin('32.01', null))).toMatchObject({
      lead: 'Deja 67.9%. Tu meta es 68%.',
      more: '',
    });
  });
});

describe('the alerts of a branch', () => {
  it('are its own and the restaurant’s, counts and prices first, without the ones that ended', () => {
    const there = { ...low, id: 'there', location_id: 'polanco' };
    const ended = { ...low, id: 'ended', status: 'resolved' as const };
    const all = [margin('40'), low, there, ended, price(1), count];
    expect(alertsAt(all, 'centro').map((a) => a.kind)).toEqual([
      'inventory_variance',
      'price_increase',
      'low_stock',
      'margin_breach',
    ]);
    expect(alertsAt(all, 'polanco').map((a) => a.id)).toEqual(['price_increase', 'there']);
    expect(pendingIn([low, { ...price(1), status: 'acknowledged' }])).toBe(1);
  });

  it('open what they are about', () => {
    expect(opens(price(1), 'centro')).toEqual({ tab: 'stock', id: 'x', place: 'centro' });
    expect(opens(count, 'polanco')).toEqual({ tab: 'counts', id: 'x', place: 'centro' });
    expect(opens(margin('40'), 'centro').tab).toBe('recipes');
  });
});
