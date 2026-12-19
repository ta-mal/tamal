import { describe, expect, it } from 'vitest';
import type { OrderLine } from '@tamal/api-client';
import type { TicketRow } from './lines';
import { newestRow } from './useRevealNewest';

const row = (key: string, qty: string): TicketRow => ({
  key,
  line: { id: key, qty } as OrderLine,
  weight: false,
});

describe('newestRow', () => {
  it('names the new row', () => {
    const before = new Map([['a', '1']]);
    expect(newestRow(before, [row('a', '1'), row('b', '1')])).toBe('b');
  });

  it('names a row that has more than before, even above the others', () => {
    const before = new Map([
      ['a', '1'],
      ['b', '1'],
    ]);
    expect(newestRow(before, [row('a', '2'), row('b', '1')])).toBe('a');
  });

  it('names nothing for fewer, the same, or no earlier render', () => {
    const before = new Map([['a', '2']]);
    expect(newestRow(before, [row('a', '1')])).toBeNull();
    expect(newestRow(before, [row('a', '2')])).toBeNull();
    expect(newestRow(null, [row('a', '1')])).toBeNull();
  });

  it('names nothing when an order loads into an empty ticket', () => {
    expect(newestRow(new Map(), [row('a', '1'), row('b', '1'), row('c', '1')])).toBeNull();
  });
});
