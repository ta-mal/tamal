import { describe, expect, it } from 'vitest';
import { kitchenTitle, pickupNumber, pickupTitle } from './orders';

const counter = (folio: string, name: string | null = null) => ({
  channel: 'counter' as const,
  table_label: null,
  name,
  folio,
});

describe('the number staff call a counter or takeout guest by (TM-1907)', () => {
  it('is the device letter and the folio count without its zeros, so C-0006 is "C-6"', () => {
    expect(pickupNumber(counter('C-0006'))).toBe('C-6');
    expect(pickupNumber(counter('C-0412'))).toBe('C-412');
    expect(pickupNumber(counter('C-12345'))).toBe('C-12345');
  });

  it('keeps the device letter, so two tablets never give the same number', () => {
    expect(pickupNumber(counter('A-0006'))).toBe('A-6');
    expect(pickupNumber(counter('B-0006'))).toBe('B-6');
    expect(pickupNumber(counter('A-0006'))).not.toBe(pickupNumber(counter('B-0006')));
  });

  it('keeps a prefix with a digit apart from a letter and a longer count', () => {
    // Prefix "A1" at 6 and prefix "A" at 16 would both read "A16" with no separator.
    expect(pickupNumber(counter('A1-0006'))).toBe('A1-6');
    expect(pickupNumber(counter('A-0016'))).toBe('A-16');
    expect(pickupNumber(counter('A1-0006'))).not.toBe(pickupNumber(counter('A-0016')));
  });

  it('is none for a table order, and none for a folio it cannot read', () => {
    expect(pickupNumber({ table_label: '4', folio: 'C-0006' })).toBeNull();
    expect(pickupNumber(counter('sin-folio'))).toBeNull();
    expect(pickupNumber(counter(''))).toBeNull();
  });

  it('reads "Pedido C-6" on its own', () => {
    expect(pickupTitle({ table_label: null, folio: 'C-0006' })).toBe('Pedido C-6');
  });
});

describe('the heading of a Cocina ticket (TM-1907)', () => {
  it('leads with the number of a counter sale, then the name when one was given', () => {
    expect(kitchenTitle(counter('C-0006'))).toBe('Pedido C-6');
    expect(kitchenTitle(counter('C-0006', 'Luis'))).toBe('Pedido C-6 · Luis');
  });

  it('does the same for a takeout, and leaves a table as it was', () => {
    expect(
      kitchenTitle({ channel: 'takeout', table_label: null, name: 'Ana', folio: 'A-0031' }),
    ).toBe('Pedido A-31 · Ana');
    expect(
      kitchenTitle({ channel: 'dine_in', table_label: '4', name: null, folio: 'C-0006' }),
    ).toBe('Mesa 4');
  });

  it('four sales paid first give four different headings', () => {
    const titles = ['C-0003', 'C-0004', 'C-0005', 'C-0006'].map((f) => kitchenTitle(counter(f)));
    expect(new Set(titles).size).toBe(4);
  });
});
