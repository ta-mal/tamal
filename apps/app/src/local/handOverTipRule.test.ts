import type { Order, OrderEvent, Permission } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from './fixtures.testing';
import { handOverCounts, tipRuleKind } from './handOverTipRule';

/**
 * #1806 review round 1: the words of a hand-over say whose the next tips are only when the server
 * will count it (#1602): its giver (the floor's holder) holds the table by the hand-overs that
 * count, and the person tapping is the giver, the receiver or a manager (`pos.reopen`). Else the
 * server stores it marked and the tips stay with who held the table, so the words must say so.
 */
const ANA = id(315);
const BETO = id(316);
const CARLA = id(317);
const PEPE = id(318);
const WAITER: Permission[] = ['pos.sell'];
const MANAGER: Permission[] = ['pos.sell', 'pos.reopen'];

function order(assigned: string, events: OrderEvent[] = []): Order {
  return {
    id: id(902),
    status: 'open',
    opened_at: '2026-12-27T20:00:00.000Z',
    opened_by: ANA,
    assigned_to: assigned,
    events,
    payments: [],
  } as unknown as Order;
}

/** Carla (a waiter) gave Ana's table to Beto: the server marked it, so it is still Ana's. */
const marked = order(BETO, [
  {
    id: id(5001),
    kind: 'waiter_changed',
    at: '2026-12-27T20:10:00.000Z',
    by: CARLA,
    data: { from: ANA, to: BETO },
    unproven: true,
  } as unknown as OrderEvent,
]);

describe('whether a hand-over moves the next tips (#1806)', () => {
  it('counts when the holder, the receiver or a manager makes it', () => {
    expect(handOverCounts(order(ANA), WAITER, ANA, PEPE)).toBe(true);
    expect(handOverCounts(order(ANA), WAITER, PEPE, PEPE)).toBe(true);
    expect(handOverCounts(order(ANA), MANAGER, id(313), PEPE)).toBe(true);
  });

  it('does not count when a third waiter hands it to someone else', () => {
    expect(handOverCounts(order(ANA), WAITER, CARLA, PEPE)).toBe(false);
  });

  it('does not count from a floor holder the server never confirmed, even for a manager', () => {
    expect(handOverCounts(marked, MANAGER, id(313), PEPE)).toBe(false);
    expect(handOverCounts(marked, WAITER, BETO, PEPE)).toBe(false);
  });
});

describe('what the sheet says before the tap (#1806)', () => {
  it('"counts" for the holder and a manager, "self" for a third waiter', () => {
    expect(tipRuleKind(order(ANA), WAITER, ANA)).toBe('counts');
    expect(tipRuleKind(order(ANA), MANAGER, id(313))).toBe('counts');
    expect(tipRuleKind(order(ANA), WAITER, CARLA)).toBe('self');
  });

  it('"manager" when the floor holder is not the one the server counts', () => {
    expect(tipRuleKind(marked, MANAGER, id(313))).toBe('manager');
  });
});
