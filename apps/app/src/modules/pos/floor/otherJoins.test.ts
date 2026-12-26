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
    expect(joinsByOthers(floor, known, ME)).toEqual([]);
    expect(joinsByOthers(floor, known, ME)).toEqual([]);
  });

  it('names the table when a pull brings a new mark from another device, once', () => {
    const known: KnownMarks = new Map();
    joinsByOthers(floorOf([bill(1), bill(2)]), known, ME);
    const after = floorOf([withMark(bill(1), 'm1', OTHER)]);
    expect(joinsByOthers(after, known, ME)).toEqual([MESA.id]);
    expect(joinsByOthers(after, known, ME)).toEqual([]);
  });

  // #1447: the rescue's mark that only carried a take-off on moved no dish.
  it('says nothing of a mark that only carried a take-off on', () => {
    const known: KnownMarks = new Map();
    joinsByOthers(floorOf([bill(1), bill(2)]), known, ME);
    const marked = withMark(bill(1), 'm1', OTHER);
    const events = (marked.events ?? []).map((e) =>
      e.id === 'm1' ? { ...e, data: { line_count: 0, carried_take_offs: 1 } } : e,
    );
    expect(joinsByOthers(floorOf([{ ...marked, events }]), known, ME)).toEqual([]);
    // A mark that names copies moved dishes, whatever else it says: it is told.
    const withCopies = (marked.events ?? []).map((e) =>
      e.id === 'm1'
        ? { ...e, id: 'm2', data: { line_count: 0, carried_take_offs: 1, copy_of: [] } }
        : e,
    );
    expect(joinsByOthers(floorOf([{ ...marked, events: withCopies }]), known, ME)).toEqual([
      MESA.id,
    ]);
  });

  it('never tells this tablet about its own join', () => {
    const known: KnownMarks = new Map();
    joinsByOthers(floorOf([bill(1), bill(2)]), known, ME);
    expect(joinsByOthers(floorOf([withMark(bill(1), 'm1', ME)]), known, ME)).toEqual([]);
  });

  // #1298: no clock decides this, so another tablet's clock, slow or fast, changes nothing.
  it('a first pull of old history onto an empty floor is silent, whatever the marks say', () => {
    const known: KnownMarks = new Map();
    expect(joinsByOthers(floorOf([]), known, ME)).toEqual([]);
    const history = floorOf([
      withMark(bill(1), 'm1', OTHER, T0_MS - 3_600_000),
      withMark(bill(2), 'm2', OTHER, T0_MS + 3_600_000),
    ]);
    expect(joinsByOthers(history, known, ME)).toEqual([]);
    expect(joinsByOthers(history, known, ME)).toEqual([]);
  });

  it('a join whose mark carries a slow or fast clock is told all the same once the floor has bills', () => {
    const known: KnownMarks = new Map();
    joinsByOthers(floorOf([bill(1)]), known, ME);
    const slow = withMark(bill(2), 'm1', OTHER, T0_MS - 3_600_000);
    expect(joinsByOthers(floorOf([bill(1), slow]), known, ME)).toEqual([MESA.id]);
    const fast = withMark(bill(3), 'm2', OTHER, T0_MS + 3_600_000);
    expect(joinsByOthers(floorOf([bill(1), slow, fast]), known, ME)).toEqual([MESA.id]);
  });
});
