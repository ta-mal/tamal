import { readFileSync } from 'node:fs';
import type { KitchenState, StationKind } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { type KitchenMark, kitchenStatus, needsManagerPin, settleKitchen } from './kitchenClose';

/**
 * #1837 (proposed, "ultima-llamada"): the kitchen's last call and close, read as on the server:
 * the server's pure rules (`tamal_pos_core.kitchen`), the mock, the database and this tablet read
 * the same cases (`packages/api-contracts/vectors/kitchen_state.json`).
 */
interface VectorMark {
  state: KitchenState;
  at: string;
  minutes: number | null;
  by: string | null;
}

interface Spec {
  orders: { name: string; marks: VectorMark[]; ends: VectorMark }[];
  status: {
    name: string;
    mark: VectorMark | null;
    ends_at: string | null;
    now: string;
    status: KitchenState;
    closes_at: string | null;
  }[];
  needs_pin: {
    name: string;
    status: KitchenState;
    stations: (StationKind | 'unknown')[];
    needs_pin: boolean;
  }[];
}

const spec = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/kitchen_state.json', import.meta.url),
    'utf8',
  ),
) as Spec;

const markOf = (v: VectorMark): KitchenMark => ({
  state: v.state,
  changedAt: v.at,
  minutes: v.minutes,
  by: v.by,
});

/** Every order of `items` (a few marks: all of them). */
function orders<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) =>
    orders([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

describe('the kitchen mark that stands, in any order of arrival (#1837)', () => {
  it.each(spec.orders)('$name', (c) => {
    for (const arrival of orders(c.marks)) {
      const stands = settleKitchen(null, arrival.map(markOf));
      expect(stands).toEqual(markOf(c.ends));
    }
  });
});

describe('what holds now, on the server’s clock (#1837)', () => {
  it.each(spec.status)('$name', (c) => {
    const now = kitchenStatus(
      c.mark === null ? null : markOf(c.mark),
      c.ends_at === null ? null : Date.parse(c.ends_at),
      Date.parse(c.now),
    );
    expect(now.state).toBe(c.status);
    expect(now.closesAt).toBe(c.closes_at === null ? null : Date.parse(c.closes_at));
  });
});

describe('which dishes need a manager’s PIN to go (#1837)', () => {
  it.each(spec.needs_pin)('$name', (c) => {
    const kinds = c.stations.map((kind) => (kind === 'unknown' ? null : kind));
    expect(needsManagerPin(c.status, kinds)).toBe(c.needs_pin);
  });
});
