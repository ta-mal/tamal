import { describe, expect, it } from 'vitest';
import type { Order } from '@tamal/api-client';
import { id } from '../../../local/fixtures.testing';
import type { TicketRow } from './lines';
import { leaveAsks, othersDrafts } from './leaveUnsent';

/**
 * #1718 (waiter loop r30): leaving a table that holds another waiter's unsent dish never asks the
 * person at the screen to send it: the leave question counts only her own dishes unless she holds
 * the table, and the dishes stay unsent for whoever does.
 */
const ANA = id(15);
const BETO = id(16);
const MARISOL = id(13);
const row = (key: string, by: string) =>
  ({ key, line: { id: key, created_by: by, qty: '1' }, weight: false }) as unknown as TicketRow;
const heldBy = (who: string) => ({ assigned_to: who }) as unknown as Order;

describe('the unsent dishes the leave question leaves out (#1718)', () => {
  it('a manager leaving a table Ana handed to Beto is not asked about Ana’s dish', () => {
    const rows = [row('a', ANA), row('m', MARISOL)];
    expect([...othersDrafts(rows, heldBy(BETO), MARISOL)]).toEqual(['a']);
  });

  it('the new holder is asked about every unsent dish, the old waiter’s too', () => {
    const rows = [row('a', ANA), row('b', BETO)];
    expect(othersDrafts(rows, heldBy(BETO), BETO).size).toBe(0);
  });

  it('#1725: a combo part still owed is asked about when no other waiter’s draft is on the table', () => {
    // Her own table: the question's Enviar sends only her dishes and the owed drink.
    expect(leaveAsks({ mine: 0, owed: 1, others: 0 })).toBe(1);
    expect(leaveAsks({ mine: 2, owed: 1, others: 0 })).toBe(3);
    // Another waiter's draft there: its Enviar would send that draft too, so the part is left out.
    expect(leaveAsks({ mine: 0, owed: 1, others: 1 })).toBe(0);
    expect(leaveAsks({ mine: 1, owed: 1, others: 1 })).toBe(1);
  });

  it('with nobody signed in or no order, nothing is left out', () => {
    expect(othersDrafts([row('a', ANA)], heldBy(BETO), null).size).toBe(0);
    expect(othersDrafts([row('a', ANA)], null, MARISOL).size).toBe(0);
  });
});
