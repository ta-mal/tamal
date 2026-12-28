import { describe, expect, it } from 'vitest';
import { kitchenTitle, pickupNumber, pickupTitle } from './orders';

const counter = (folio: string, name: string | null = null) => ({
  channel: 'counter' as const,
  table_label: null,
  name,
  folio,
});

describe('the number staff call a counter or takeout guest by (TM-1907)', () => {
  it('is the folio without its zeros, so C-0006 is "C6"', () => {
    expect(pickupNumber(counter('C-0006'))).toBe('C6');
    expect(pickupNumber(counter('C-0412'))).toBe('C412');
    expect(pickupNumber(counter('C-12345'))).toBe('C12345');
  });

  it('keeps the device letter, so two tablets never give the same number', () => {
    expect(pickupNumber(counter('A-0006'))).toBe('A6');
    expect(pickupNumber(counter('B-0006'))).toBe('B6');
    expect(pickupNumber(counter('A-0006'))).not.toBe(pickupNumber(counter('B-0006')));
  });

  it('is none for a table order, and none for a folio it cannot read', () => {
    expect(pickupNumber({ table_label: '4', folio: 'C-0006' })).toBeNull();
    expect(pickupNumber(counter('sin-folio'))).toBeNull();
    expect(pickupNumber(counter(''))).toBeNull();
  });

  it('reads "Pedido C6" on its own', () => {
    expect(pickupTitle({ table_label: null, folio: 'C-0006' })).toBe('Pedido C6');
  });
});

describe('the heading of a Cocina ticket (TM-1907)', () => {
  it('leads with the number of a counter sale, then the name when one was given', () => {
    expect(kitchenTitle(counter('C-0006'))).toBe('Pedido C6');
    expect(kitchenTitle(counter('C-0006', 'Luis'))).toBe('Pedido C6 · Luis');
  });

  it('does the same for a takeout, and leaves a table as it was', () => {
    expect(
      kitchenTitle({ channel: 'takeout', table_label: null, name: 'Ana', folio: 'A-0031' }),
    ).toBe('Pedido A31 · Ana');
    expect(
      kitchenTitle({ channel: 'dine_in', table_label: '4', name: null, folio: 'C-0006' }),
    ).toBe('Mesa 4');
  });

  it('four sales paid first give four different headings', () => {
    const titles = ['C-0003', 'C-0004', 'C-0005', 'C-0006'].map((f) => kitchenTitle(counter(f)));
    expect(new Set(titles).size).toBe(4);
  });
});
