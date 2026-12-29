import { computeOrder } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { id } from '../../local/fixtures.testing';
import { closedDue } from './closedDue';
import { r96, r96BRangMore } from './closedDue.testing';

describe('what a closed bill still owes (#1988, waiter loop r96)', () => {
  it('is the Gringa another tablet rang offline before the close, named', () => {
    const due = closedDue(r96().merged);
    expect(due?.due).toBe(6500);
    expect(due?.lines?.map((l) => l.name)).toEqual(['Gringa']);
  });

  it('is nothing on the bill the closing tablet charged in full', () => {
    expect(r96().closedByB.status).toBe('closed');
    expect(closedDue(r96().closedByB)).toBeNull();
  });

  it('says the amount alone when the newest dishes do not add up to it', () => {
    // B charged $20.00 of the $25.00 taco: $70.00 is due, and no run of newest dishes makes it
    const { merged } = r96(2000);
    expect(merged.status).toBe('closed');
    expect(closedDue(merged)).toEqual({ due: 7000, lines: null });
  });

  it('names the offline dish, not a dish the closing tablet rang later at the same price', () => {
    const merged = r96BRangMore();
    expect(merged.status).toBe('closed');
    const due = closedDue(merged);
    expect(due?.due).toBe(6500);
    expect(due?.lines?.map((l) => l.name)).toEqual(['Gringa']);
  });

  it('names nothing once a payment was reversed: the due is then a paid dish', () => {
    const { merged } = r96();
    const [paid] = merged.payments ?? [];
    if (paid === undefined) throw new Error('r96 has a payment');
    const reversal = { at: paid.created_at, by: id(301), reason_code: 'error' };
    const reversed = computeOrder({ ...merged, payments: [{ ...paid, reversal }] });
    expect(closedDue(reversed)).toEqual({ due: 9000, lines: null });
  });

  it('is nothing on an open bill', () => {
    expect(closedDue({ ...r96().merged, status: 'open' })).toBeNull();
  });
});
