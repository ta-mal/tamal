import { describe, expect, it } from 'vitest';
import type { Order } from '@tamal/api-client';
import { seatCheckName } from './seatChecks';

const line = (id: string, check_id: string, seat: number | null, over = {}) => ({
  id,
  check_id,
  seat,
  void: null,
  superseded_by: null,
  qty: '1',
  ...over,
});

const orderOf = (split_mode: string, checks: string[], lines: unknown[]) =>
  ({
    split_mode,
    checks: checks.map((id, i) => ({ id, seq: i + 1, in_split: true })),
    lines,
  }) as unknown as Order;

/** The seat name of the check at `index` of the order. */
function nameOf(order: Order, index: number): string | null {
  const check = order.checks[index];
  if (check === undefined) throw new Error(`no check ${String(index)}`);
  return seatCheckName(order, check);
}

describe('a check of a split by seat is named by its seat (#1321)', () => {
  const split = orderOf(
    'by_item',
    ['c1', 'c2', 'c3'],
    [line('a', 'c1', 1), line('b', 'c2', 3), line('c', 'c3', 4), line('d', 'c2', null)],
  );

  it('names each check Asiento N, with the seat number of its dishes', () => {
    expect(nameOf(split, 0)).toBe('Asiento 1');
    expect(nameOf(split, 1)).toBe('Asiento 3');
    expect(nameOf(split, 2)).toBe('Asiento 4');
  });

  it('names the checks of a split with shared dishes too (#1289)', () => {
    const shared = orderOf(
      'by_seat',
      ['c1', 'c2'],
      [line('a', 'c1', 1), line('b', 'c2', 3), line('c', 'c1', null)],
    );
    expect(nameOf(shared, 0)).toBe('Asiento 1');
    expect(nameOf(shared, 1)).toBe('Asiento 3');
  });

  it('falls back to the numbered name when a check mixes seats or holds no seat', () => {
    const mixed = orderOf(
      'by_item',
      ['c1', 'c2'],
      [line('a', 'c1', 1), line('b', 'c1', 2), line('c', 'c2', 3)],
    );
    expect(nameOf(mixed, 0)).toBeNull();
    expect(nameOf(mixed, 1)).toBeNull();
    const twice = orderOf('by_item', ['c1', 'c2'], [line('a', 'c1', 2), line('b', 'c2', 2)]);
    expect(nameOf(twice, 0)).toBeNull();
    const none = orderOf('by_item', ['c1', 'c2'], [line('a', 'c1', 1), line('b', 'c2', null)]);
    expect(nameOf(none, 0)).toBeNull();
  });

  it('never names an equal split or an unsplit order by seat; a voided dish does not count', () => {
    const equal = orderOf('equal', ['c1', 'c2'], [line('a', 'c1', 1), line('b', 'c1', 2)]);
    expect(nameOf(equal, 0)).toBeNull();
    const voided = orderOf(
      'by_item',
      ['c1', 'c2'],
      [line('a', 'c1', 1), line('b', 'c2', 2), line('x', 'c2', 5, { void: { at: 'x' } })],
    );
    expect(nameOf(voided, 1)).toBe('Asiento 2');
  });
});
