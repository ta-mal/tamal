import { centavos, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, T0 } from './fixtures.testing';
import { closeShift, recountShift } from './shiftDocs';

/** TM-2105 (proposed): a close and a recount write the dollars counted and expected. */
const ACTOR = { by: id(300), deviceId: id(900), now: Date.parse(T0) };
const counted = [{ denomination: centavos(50000), count: 2 }];

function shift(more: Partial<Shift> = {}): Shift {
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
    ...more,
  };
}

describe('the dollars of a close', () => {
  it('writes the dollars counted and the dollars the drawer should hold', () => {
    const closed = closeShift(
      shift(),
      { counted, expected: 100000, note: null, countedUsd: 1500, expectedUsd: 2000 },
      ACTOR,
    );
    expect(closed.close).toMatchObject({ counted_usd: 1500, expected_usd: 2000 });
  });

  it('with no dollars counted writes null and the expected dollars (0 when none)', () => {
    const closed = closeShift(shift(), { counted, expected: 100000, note: null }, ACTOR);
    expect(closed.close?.counted_usd).toBeNull();
    expect(closed.close?.expected_usd).toBe(0);
  });

  it('refuses dollars that are not whole US cents', () => {
    expect(() =>
      closeShift(shift(), { counted, expected: 0, note: null, countedUsd: 10.5 }, ACTOR),
    ).toThrow();
    expect(() =>
      closeShift(shift(), { counted, expected: 0, note: null, countedUsd: -1 }, ACTOR),
    ).toThrow();
  });

  it('a recount keeps the dollars the close was counted against and writes the new count', () => {
    const closed = closeShift(
      shift(),
      { counted, expected: 100000, note: null, countedUsd: 1500, expectedUsd: 2000 },
      ACTOR,
    );
    const again = recountShift(
      closed,
      {
        counted,
        reason: 'Conté mal los dólares',
        lateCash: centavos(0),
        lateUntil: 0,
        countedUsd: 2000,
      },
      { ...ACTOR, now: ACTOR.now + 1000 },
    );
    expect(again.close).toMatchObject({ counted_usd: 2000, expected_usd: 2000 });
  });

  it('a recount with no dollar count keeps the dollars the close counted', () => {
    const closed = closeShift(
      shift(),
      { counted, expected: 100000, note: null, countedUsd: 1500, expectedUsd: 2000 },
      ACTOR,
    );
    const again = recountShift(
      closed,
      { counted, reason: 'Conté mal', lateCash: centavos(0), lateUntil: 0 },
      { ...ACTOR, now: ACTOR.now + 1000 },
    );
    expect(again.close?.counted_usd).toBe(1500);
  });
});
