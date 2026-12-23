import type { Area, Order, Table } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { id, LOCATION_ID } from '../../../local/fixtures.testing';
import type { Floor } from '../../../local/queries';
import { mount, render } from '../order/hookHarness.testing';
import { ANA_ID, openOrderOf, T0_MS } from './orders.testing';
import { useFloorJoinWatch } from './JoinNotice';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('../order/hookHarness.testing')).hooks,
}));

// #1361: the hook itself, not only its pure `joinsByOthers`: what it does as floors arrive.
const AREA: Area = { id: id(11), location_id: LOCATION_ID, name: 'Salón', version: 1 };
const MESA: Table = { id: id(410), area_id: AREA.id, label: '5', version: 1 };
const withMark = (order: Order, deviceId: string): Order => ({
  ...order,
  events: [
    {
      id: 'm1',
      kind: 'merged_in',
      at: new Date(T0_MS).toISOString(),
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

beforeEach(() => {
  mount();
});

describe('useFloorJoinWatch', () => {
  it('stays quiet for the floor it opened with, then says the table of a join another tablet made', () => {
    const said: (readonly string[])[] = [];
    const watch = (floor: Floor) => {
      render(() => {
        useFloorJoinWatch(floor, 'me', (tables) => said.push(tables));
      });
    };
    watch(floorOf([bill(1), bill(2)]));
    watch(floorOf([bill(1), bill(2)]));
    expect(said).toEqual([]);
    watch(floorOf([withMark(bill(1), 'other')]));
    watch(floorOf([withMark(bill(1), 'other')]));
    // The effect of the last render has not run yet; the next render runs it.
    watch(floorOf([withMark(bill(1), 'other')]));
    expect(said).toEqual([[MESA.id]]);
  });

  it('says nothing about a join this tablet made itself', () => {
    const said: (readonly string[])[] = [];
    const watch = (floor: Floor) => {
      render(() => {
        useFloorJoinWatch(floor, 'me', (tables) => said.push(tables));
      });
    };
    watch(floorOf([bill(1), bill(2)]));
    watch(floorOf([withMark(bill(1), 'me')]));
    watch(floorOf([withMark(bill(1), 'me')]));
    expect(said).toEqual([]);
  });
});
