import type { MenuItem, Order } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGUA, id, LOCATION_ID } from '../../local/fixtures.testing';
import { addLine, type Actor, openOrder, removeLine } from '../../local/orderDocs';
import { releaseOrder } from '../../local/release';
import { mount, render } from './order/hookHarness.testing';
import { ticketRows } from './order/lines';
import { type OrderTarget, useOrderActions } from './useOrderActions';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./order/hookHarness.testing')).hooks,
}));

/**
 * #1922 "liberar-mesa": the trash on the table's only dish frees it. A dish tapped right after,
 * before the screen shows the free table, opens a new bill on the table instead of failing on
 * the released one ("Este pedido ya no está abierto.").
 */
const store = vi.hoisted(() => {
  const state = {
    added: [] as { orderId: string | null; tableId?: string | null }[],
    released: null as Order | null,
  };
  const commands = {
    removeDish: () => Promise.resolve(state.released),
    addDish: (target: { orderId: string | null; tableId?: string | null }) => {
      state.added.push({ orderId: target.orderId, tableId: target.tableId ?? null });
      return new Promise<never>(() => undefined);
    },
  };
  return { commands, state };
});

vi.mock('../../local/orderStore', async () => ({
  PosError: (await import('../../local/orderDocs')).PosError,
  useOrderCommands: () => store.commands,
}));
vi.mock('../../local/useStations', () => ({ useStations: () => [] }));

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-13T18:00:00Z');
const TABLE = { id: id(401), label: '5' };
const actor = (offset: number): Actor => ({ by: id(300), deviceId: id(901), now: T + offset });

const opened = (): Order => {
  const order = openOrder({ location: LOCATION, folio: 'A-0001', table: TABLE }, actor(0));
  return addLine(order, { item: AGUA }, actor(1000));
};
const target: OrderTarget = { orderId: null, tableId: TABLE.id };
const taco = { id: 'taco', name: 'Taco' } as unknown as MenuItem;
const screen = (order: Order) => render(() => useOrderActions(target, order, () => undefined));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  mount();
  store.state.added = [];
});

describe('a dish tapped right after the trash freed the table (#1922)', () => {
  it('opens a new bill on the table, not on the released one', async () => {
    const bill = opened();
    const line = bill.lines?.[0];
    if (line === undefined) throw new Error('no line');
    store.state.released = releaseOrder(removeLine(bill, line.id, actor(2000)), actor(2000));
    const row = ticketRows(bill)[0];
    if (row === undefined) throw new Error('no row');
    screen(bill);
    const tapped = screen(bill);
    tapped.remove(row.key);
    await settle();
    // The screen has not caught up yet: the tap still comes from the bill it showed.
    tapped.add(taco);
    await settle();
    expect(store.state.added).toEqual([{ orderId: null, tableId: TABLE.id }]);
  });

  it('a dish tapped on a bill still open goes on that bill', async () => {
    const bill = opened();
    screen(bill);
    screen(bill).add(taco);
    await settle();
    expect(store.state.added).toEqual([{ orderId: bill.id, tableId: TABLE.id }]);
  });
});
