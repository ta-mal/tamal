import type { Shift } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, T0 } from './fixtures.testing';
import { closeShift, recountShift } from './shiftDocs';

const ACTOR = { by: id(300), deviceId: id(900), now: Date.parse(T0) };
const COUNT = [{ denomination: centavos(50000), count: 2 }];

function open(): Shift {
  return {
    id: id(700),
    location_id: LOCATION_ID,
    device_id: id(900),
    business_date: '2026-12-13',
    opened_at: T0,
    opened_by: id(300),
    opening_float: centavos(100000),
    status: 'open',
    close: null,
    updated_at: T0,
    flags: [],
  };
}

const closed = (note: string | null) =>
  closeShift(open(), { counted: COUNT, expected: 110000, note }, ACTOR);
const later = { ...ACTOR, now: ACTOR.now + 60_000 };
const recount = (shift: Shift) =>
  recountShift(
    shift,
    {
      counted: COUNT,
      reason: 'Conté mal',
      lateCash: centavos(0),
      lateUntil: Number.NEGATIVE_INFINITY,
    },
    later,
  );

describe('a recount keeps the reason the close gave (#1998)', () => {
  it('carries the standing close note into the new close', () => {
    const next = recount(closed('Cambio mal dado'));
    expect(next.close?.note).toBe('Cambio mal dado');
    expect(next.close?.recount_reason).toBe('Conté mal');
  });

  it('leaves the note out when the close had none', () => {
    const next = recount(closed(null));
    expect(next.close).not.toHaveProperty('note');
  });

  it('carries it through a second recount', () => {
    const once = recount(closed('Pago sin registrar'));
    const twice = recountShift(
      once,
      {
        counted: COUNT,
        reason: 'Otra vez',
        lateCash: centavos(0),
        lateUntil: Number.NEGATIVE_INFINITY,
      },
      { ...later, now: later.now + 60_000 },
    );
    expect(twice.close?.note).toBe('Pago sin registrar');
  });
});
