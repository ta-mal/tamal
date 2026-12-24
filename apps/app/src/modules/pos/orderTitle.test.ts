import { describe, expect, it } from 'vitest';
import { orderTitle } from './orders';

describe('the title of an order (#1246)', () => {
  it('says the name of an order with no table first, and nothing new without one', () => {
    expect(orderTitle({ channel: 'takeout', table_label: null, name: 'Ana' })).toBe(
      'Ana · Para llevar',
    );
    expect(orderTitle({ channel: 'counter', table_label: null, name: 'Barra 2' })).toBe(
      'Barra 2 · Venta rápida',
    );
    expect(orderTitle({ channel: 'takeout', table_label: null, name: null })).toBe('Para llevar');
    expect(orderTitle({ channel: 'takeout', table_label: null })).toBe('Para llevar');
  });

  it('keeps the table of a table order', () => {
    expect(orderTitle({ channel: 'dine_in', table_label: '4', name: 'Ana' })).toBe('Mesa 4');
  });
});
