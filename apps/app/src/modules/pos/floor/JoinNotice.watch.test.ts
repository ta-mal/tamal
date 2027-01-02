import type { Area, Order, OrderEvent, Station, Table } from '@tamal/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { id, LOCATION_ID } from '../../../local/fixtures.testing';
import type { Floor } from '../../../local/queries';
import { noteServerTime, resetServerClock, startStamping } from '../../../local/serverClock';
import { mount, render } from '../order/hookHarness.testing';
import { ANA_ID, lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { useFloorJoinWatch, useSentTwiceWatch } from './JoinNotice';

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

describe('useSentTwiceWatch on a tablet whose clock is off (TM-2153)', () => {
  afterEach(() => {
    resetServerClock();
    vi.useRealTimers();
  });

  it('reads the window on the clock the sends are stamped with', () => {
    // The tablet runs an hour fast; the pull measured it, so this PIN session stamps on the
    // server's clock and both sends carry server instants a minute old.
    const tabletNow = T0_MS + 60 * MINUTE + MINUTE;
    vi.useFakeTimers({ now: tabletNow });
    noteServerTime(new Date(T0_MS + MINUTE).toISOString(), tabletNow);
    startStamping();
    const kitchen = id(701);
    const gringa = lineOf(2, 'Gringa', 8500, { sent_at: new Date(T0_MS).toISOString() });
    const send = (n: number, by: string, device: string, ms: number): OrderEvent =>
      ({
        id: id(8950 + n),
        kind: 'sent',
        at: new Date(ms).toISOString(),
        by,
        device_id: device,
        data: { station_id: kitchen, line_ids: [gringa.id] },
      }) as unknown as OrderEvent;
    const order: Order = {
      ...openOrderOf(7, { table: MESA, lines: [gringa] }),
      events: [send(1, ANA_ID, 'other', T0_MS), send(2, id(312), 'me', T0_MS + 1500)],
    };
    const floor: Floor = {
      ...floorOf([order]),
      stations: [{ id: kitchen, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[],
    };
    const said: (string | null)[][] = [];
    const watch = () => {
      render(() => {
        useSentTwiceWatch(floor, 'me', (tableId, name) => said.push([tableId, name]));
      });
    };
    watch();
    // The effect of the last render has not run yet; the next render runs it.
    watch();
    expect(said).toEqual([[MESA.id, 'Ana']]);
  });
});
