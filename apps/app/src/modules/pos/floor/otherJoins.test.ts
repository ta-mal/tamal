import type { Area, Order, Table } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from '../../../local/fixtures.testing';
import type { Floor } from '../../../local/queries';
import { ANA_ID, openOrderOf, T0_MS } from './orders.testing';
import { joinsByOthers, type KnownMarks } from './otherJoins';

// #1294: a floor that is only looked at is told of a join another tablet made.
const AREA: Area = { id: id(11), location_id: LOCATION_ID, name: 'Salón', version: 1 };
const MESA: Table = { id: id(410), area_id: AREA.id, label: '5', version: 1 };
const ME = 'device-me';
const OTHER = 'device-other';

const withMark = (order: Order, markId: string, deviceId: string, at = T0_MS): Order => ({
  ...order,
  events: [
    ...(order.events ?? []),
    {
      id: markId,
      kind: 'merged_in',
      at: new Date(at).toISOString(),
      device_id: deviceId,
    } as NonNullable<Order['events']>[number],
  ],
});
const floorOf = (orders: Order[]): Floor => ({
  areas: [{ area: AREA, tables: [{ table: MESA, orders }] }],
  elsewhere: [],
  names: { [ANA_ID]: 'Ana' },
  waiters: [],
});
const bill = (n: number) => openOrderOf(n, { table: MESA });

describe('joins another tablet made, seen from the floor', () => {
  it('says nothing about marks the floor already held when it opened', () => {
    const known: KnownMarks = new Map();
    const floor = floorOf([withMark(bill(1), 'm1', OTHER)]);
    expect(joinsByOthers(floor, known, true, ME, T0_MS)).toEqual([]);
    expect(joinsByOthers(floor, known, false, ME, T0_MS)).toEqual([]);
  });

  it('names the table when a pull brings a new mark from another device, once', () => {
    const known: KnownMarks = new Map();
    joinsByOthers(floorOf([bill(1), bill(2)]), known, true, ME, T0_MS);
    const after = floorOf([withMark(bill(1), 'm1', OTHER)]);
    expect(joinsByOthers(after, known, false, ME, T0_MS)).toEqual([MESA.id]);
    expect(joinsByOthers(after, known, false, ME, T0_MS)).toEqual([]);
  });

  it('never tells this tablet about its own join', () => {
    const known: KnownMarks = new Map();
    joinsByOthers(floorOf([bill(1), bill(2)]), known, true, ME, T0_MS);
    expect(joinsByOthers(floorOf([withMark(bill(1), 'm1', ME)]), known, false, ME, T0_MS)).toEqual(
      [],
    );
  });

  it('counts a bill it never saw only for a recent mark (a first pull of old history is silent)', () => {
    const known: KnownMarks = new Map();
    joinsByOthers(floorOf([]), known, true, ME, T0_MS);
    const old = withMark(bill(1), 'm1', OTHER, T0_MS - 3_600_000);
    expect(joinsByOthers(floorOf([old]), known, false, ME, T0_MS)).toEqual([]);
    const recent = withMark(bill(2), 'm2', OTHER, T0_MS - 10_000);
    expect(joinsByOthers(floorOf([old, recent]), known, false, ME, T0_MS)).toEqual([MESA.id]);
  });
});
