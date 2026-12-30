import type { Order } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Floor } from '../../../local/queries';
import { flushEffects, mount, render } from './hookHarness.testing';
import { arrivedText, arrivingOrder, useArrivingOrder } from './useArrivingOrder';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./hookHarness.testing')).hooks,
}));

/**
 * TM-2147 (waiter loop r128): a screen opened on a free table takes the order another tablet
 * makes there, keeps what this tablet then rings on that order, and says who opened the table.
 */

const TABLE = 'table-2';
const ZONE = 'America/Mexico_City';
const HERE = 'device-b';
const NAMES = { ana: 'Ana García', marisol: 'Marisol Pérez' };

const orderOf = (id: string, over: Partial<Order> = {}): Order =>
  ({
    id,
    table_id: TABLE,
    status: 'open',
    device_id: 'device-a',
    opened_by: 'ana',
    // 14:28 in Mexico City.
    opened_at: '2026-12-29T20:28:05Z',
    lines: [],
    ...over,
  }) as Order;

const floorOf = (orders: Order[], tableId = TABLE, joinedInto?: Order): Floor =>
  ({
    areas: [
      {
        area: { id: 'salon' },
        tables: [
          { table: { id: 'table-1', label: '1' }, orders: [] },
          {
            table: { id: tableId, label: 'T2' },
            orders,
            ...(joinedInto === undefined
              ? {}
              : { joinedInto: { order: joinedInto, table: { id: 'table-5' }, since: 0 } }),
          },
        ],
      },
    ],
    elsewhere: [],
    names: NAMES,
    waiters: [],
  }) as unknown as Floor;

/** The screen's state: the order id it shows, as `setOrderId` keeps it, and what it said. */
interface Screen {
  orderId: string | null;
  said: string[];
}
let screen: Screen;
const adopt = (id: string) => {
  screen.orderId ??= id;
};
const say = (text: string) => {
  screen.said.push(text);
};
const sayJoined = () => {
  screen.said.push('joined away');
};

function show(args: { floor: Floor | null; order?: Order | null; saving?: boolean }): void {
  render(() => {
    useArrivingOrder({
      floor: args.floor,
      tableId: TABLE,
      orderId: screen.orderId,
      order: args.order ?? null,
      saving: args.saving ?? false,
      deviceId: HERE,
      timeZone: ZONE,
      adopt,
      say,
      sayJoined,
    });
  });
  flushEffects();
}

beforeEach(() => {
  mount();
  screen = { orderId: null, said: [] };
});

describe('arrivingOrder', () => {
  it('is the oldest open order of the screen’s table, the one a join keeps', () => {
    const [older, newer] = [orderOf('o-1'), orderOf('o-2')];
    expect(arrivingOrder(floorOf([older, newer]), TABLE)?.id).toBe('o-1');
  });

  it('is none for a free table, another table, no table or no floor yet', () => {
    expect(arrivingOrder(floorOf([]), TABLE)).toBeNull();
    expect(arrivingOrder(floorOf([orderOf('o-1')], 'table-9'), TABLE)).toBeNull();
    expect(arrivingOrder(floorOf([orderOf('o-1')]), null)).toBeNull();
    expect(arrivingOrder(null, TABLE)).toBeNull();
  });

  it('is the bill that took the table in when it was joined into another table (TM-1830)', () => {
    const holding = orderOf('o-5', { table_id: 'table-5' });
    expect(arrivingOrder(floorOf([], TABLE, holding), TABLE)?.id).toBe('o-5');
  });
});

describe('arrivedText', () => {
  it('names the first name and the hour the table was opened', () => {
    expect(arrivedText(orderOf('o-1'), NAMES, ZONE)).toBe('Ana ya abrió esta mesa a las 14:28');
  });

  it('says another tablet when the staff list has no name for who opened it', () => {
    expect(arrivedText(orderOf('o-1', { opened_by: 'gone' }), NAMES, ZONE)).toBe(
      'Otra tablet ya abrió esta mesa a las 14:28',
    );
  });

  it('says "a la" for one o’clock', () => {
    const late = orderOf('o-1', { opened_at: '2026-12-30T07:05:00Z' });
    expect(arrivedText(late, NAMES, ZONE)).toBe('Ana ya abrió esta mesa a la 01:05');
  });
});

describe('useArrivingOrder', () => {
  it('takes the order another tablet made on the empty screen’s table, and says who opened it', () => {
    show({ floor: floorOf([]) });
    expect(screen.orderId).toBeNull();
    // The sync brings Ana's order: the floor read shows it on the table.
    const anas = orderOf('o-ana');
    show({ floor: floorOf([anas]) });
    expect(screen.orderId).toBe('o-ana');
    expect(screen.said).toEqual([]);
    // Its read lands: the notice, once.
    show({ floor: floorOf([anas]), order: anas });
    expect(screen.said).toEqual(['Ana ya abrió esta mesa a las 14:28']);
    show({ floor: floorOf([anas]), order: anas });
    expect(screen.said).toHaveLength(1);
  });

  it('a dish rung after the order arrived stays on that order, never a second one', () => {
    const anas = orderOf('o-ana');
    show({ floor: floorOf([anas]) });
    show({ floor: floorOf([anas]), order: anas });
    // Marisol's beer, unsent, is saved on Ana's order: the screen stays on it.
    const withBeer = orderOf('o-ana', {
      lines: [{ id: 'beer', created_by: 'marisol', sent_at: null }] as NonNullable<Order['lines']>,
    });
    show({ floor: floorOf([withBeer]), order: withBeer, saving: true });
    show({ floor: floorOf([withBeer]), order: withBeer });
    expect(screen.orderId).toBe('o-ana');
    expect(screen.said).toHaveLength(1);
  });

  it('waits while the first dish is saving: that write finds the order and the screen follows it', () => {
    const anas = orderOf('o-ana');
    show({ floor: null, saving: true });
    show({ floor: floorOf([anas]), saving: true });
    expect(screen.orderId).toBeNull();
    // The write put the dish on Ana's order (`addDish` reads the table's open order) and the
    // screen took its id: the waiter is still told whose table it was.
    screen.orderId = 'o-ana';
    show({ floor: floorOf([anas]), saving: true });
    show({ floor: floorOf([anas]), order: anas });
    expect(screen.said).toEqual(['Ana ya abrió esta mesa a las 14:28']);
  });

  it('says nothing when this tablet’s own first dish made the order', () => {
    const mine = orderOf('o-mine', { device_id: HERE, opened_by: 'marisol' });
    show({ floor: floorOf([]), saving: true });
    screen.orderId = 'o-mine';
    show({ floor: floorOf([mine]) });
    show({ floor: floorOf([mine]), order: mine });
    expect(screen.said).toEqual([]);
  });

  it('a table joined into another table’s bill meanwhile: follows that bill and says so', () => {
    const holding = orderOf('o-5', { table_id: 'table-5' });
    show({ floor: floorOf([], TABLE, holding) });
    expect(screen.orderId).toBe('o-5');
    show({ floor: floorOf([], TABLE, holding), order: holding });
    expect(screen.said).toEqual(['joined away']);
  });

  it('says so too when the bill that took the table in was made on this tablet', () => {
    const holding = orderOf('o-5', { table_id: 'table-5', device_id: HERE });
    show({ floor: floorOf([], TABLE, holding) });
    show({ floor: floorOf([], TABLE, holding), order: holding });
    expect(screen.said).toEqual(['joined away']);
  });

  it('leaves a screen that already shows an order alone', () => {
    screen.orderId = 'o-own';
    const own = orderOf('o-own', { device_id: HERE });
    show({ floor: floorOf([own, orderOf('o-other')]), order: own });
    expect(screen.orderId).toBe('o-own');
    expect(screen.said).toEqual([]);
  });
});
