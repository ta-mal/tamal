import {
  centavos,
  type MenuCategory,
  type MenuItem,
  type Order,
  type PosSnapshot,
  type PosStaff,
  type PullChanges,
  type PullResponse,
  type Shift,
} from '@tamal/api-client';

/** For tests only: a small location, as the server would send it. */

export const LOCATION_ID = '00000000-0000-4000-8000-00000000000a';
export const OTHER_LOCATION_ID = '00000000-0000-4000-8000-00000000000b';
export const T0 = '2026-12-13T18:00:00Z';

export function id(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

export const TACOS: MenuCategory = { id: id(100), name: 'Tacos', sort_order: 1, version: 1 };
export const BEBIDAS: MenuCategory = { id: id(101), name: 'Bebidas', sort_order: 2, version: 1 };

export function item(n: number, name: string, price: number, extra: Partial<MenuItem> = {}) {
  return {
    id: id(n),
    category_id: TACOS.id,
    kind: 'dish',
    name,
    price: centavos(price),
    tax_rate: '0.16',
    sort_order: n,
    version: 1,
    ...extra,
  } as MenuItem;
}

export const PASTOR = item(200, 'Taco al pastor', 2500);
export const GRINGA = item(201, 'Gringa', 6500);
export const AGUA = item(202, 'Agua de horchata', 3000, { category_id: BEBIDAS.id, kind: 'drink' });

export const ANA: PosStaff = {
  id: id(300),
  display_name: 'Ana',
  is_active: true,
  permissions: ['pos.sell'],
  role: 'waiter',
  pin: { salt_b64: 'c2FsdA', hash_b64: 'aGFzaA', iterations: 1, digits: 4 },
};

/** A manager who may void (`pos.void`): the one whose PIN the void and cancel tests use. */
export const VOID_MANAGER: PosStaff = {
  ...ANA,
  id: id(301),
  display_name: 'Marisol',
  role: 'manager',
  permissions: ['pos.sell', 'pos.void'],
};

export function order(n: number, status: Order['status'] = 'open'): Order {
  return {
    id: id(n),
    location_id: LOCATION_ID,
    status,
    folio: `A-${String(n)}`,
    lines: [],
  } as unknown as Order;
}

export function shiftOf(n: number, more: Partial<Shift> = {}): Shift {
  return {
    id: id(n),
    location_id: LOCATION_ID,
    device_id: id(900),
    business_date: '2026-12-13',
    opened_at: T0,
    opened_by: id(300),
    opening_float: centavos(1000),
    status: 'open',
    close: null,
    updated_at: T0,
    flags: [],
    ...more,
  };
}

export function snapshotOf(overrides: Partial<PosSnapshot> = {}): PosSnapshot {
  return {
    areas: [{ id: id(400), location_id: LOCATION_ID, name: 'Salón', version: 1 }],
    cash_movements: [],
    cursor: '10',
    generated_at: T0,
    location: {
      id: LOCATION_ID,
      name: 'Centro',
      timezone: 'America/Mexico_City',
      business_day_cutoff: '04:00',
      version: 1,
    },
    menu_categories: [TACOS, BEBIDAS],
    menu_items: [PASTOR, GRINGA, AGUA],
    modifier_groups: [],
    open_orders: [order(500)],
    open_shifts: [],
    settings: {} as PosSnapshot['settings'],
    shift_orders: [],
    staff: [ANA],
    stations: [],
    tables: [{ id: id(401), area_id: id(400), label: '1', version: 1 }],
    tenant: { id: id(1), name: 'Taquería' },
    ...overrides,
  };
}

export function pullOf(cursor: string, changes: PullChanges = {}, hasMore = false): PullResponse {
  return { changes, cursor, has_more: hasMore, server_time: T0 };
}
