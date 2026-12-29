import type { Order, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { takenBackWhileHeld } from './pickup';

// TM-2138 review round 1: the corte's "Programado: no llegó a cocina" is read from stamps, so a
// slow tablet's clock could put a void made after the release before the fire time. A void a
// manager allowed, or a dish already made, is never labelled. The twin of the pos-core test.

const ORDER = {
  channel: 'takeout',
  pickup_at: '2026-12-16T19:40:00Z',
  pickup_due_at: '2026-12-16T19:40:00Z',
  events: [],
} as Pick<Order, 'channel' | 'pickup_at' | 'pickup_due_at' | 'events'>;

function voided(
  update: Partial<NonNullable<OrderLine['void']>>,
): Pick<OrderLine, 'sent_at' | 'void'> {
  return {
    sent_at: '2026-12-16T18:00:00Z',
    void: {
      at: '2026-12-16T19:00:00Z',
      by: '00000000-0000-4000-8000-000000000001',
      reason_code: 'customer_changed',
      was_prepared: false,
      ...update,
    },
  };
}

describe('the corte label of a void while held (TM-2138)', () => {
  it('a waiter took it back before the fire time: labelled', () => {
    expect(takenBackWhileHeld(ORDER, voided({}))).toBe(true);
  });

  it('a manager allowed it: never labelled, whatever the stamp', () => {
    const line = voided({ authorized_by: '00000000-0000-4000-8000-000000000002' });
    expect(takenBackWhileHeld(ORDER, line)).toBe(false);
  });

  it('the dish was already made: never labelled', () => {
    expect(takenBackWhileHeld(ORDER, voided({ was_prepared: true }))).toBe(false);
  });
});
