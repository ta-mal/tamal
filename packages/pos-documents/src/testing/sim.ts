/**
 * A pretend restaurant and pretend devices, for the tests: a small menu with modifiers, and
 * `play`, which turns random numbers into the things people do to an order (add a dish, add
 * one more of it, change it or take it off before it is sent, void it, split the bill, pay,
 * close, reopen), each through the functions of this package.
 *
 * Two devices that play different moves on copies of one order are how the merge is tested:
 * what they end with is pushed to the real merge engine in Python, in both orders of arrival,
 * and compared with what the device's own merge gives (`differential.test.ts`).
 */
import {
  centavos,
  decimal,
  type Location,
  type MenuItem,
  type ModifierGroup,
  type Order,
  type PaymentMethod,
} from '@tamal/api-client';
import fc from 'fast-check';
import { isPosError } from '../errors';
import {
  type Actor,
  addLine,
  addPayment,
  assignTo,
  cancelIfEmpty,
  cancelOrder,
  closeOrder,
  type LineInput,
  moveLines,
  moveToTable,
  openOrder,
  recordTicket,
  removeLine,
  reopenOrder,
  replaceLine,
  reversePayment,
  sendLines,
  setChannel,
  setGuests,
  setLineDiscount,
  setOrderDiscount,
  setOrderNote,
  splitEqually,
  unsplit,
  voidLine,
} from '../orders';

/** A different id for each kind of thing and each number: `id(3, 2)` is menu item 2. */
export function id(kind: number, n: number): string {
  return `00000000-0000-7000-8000-${String(kind * 10_000_000 + n).padStart(12, '0')}`;
}

export const LOCATION: Location = {
  id: id(1, 1),
  name: 'Centro',
  timezone: 'America/Mexico_City',
  business_day_cutoff: '05:00:00',
  version: 1,
};
export const STAFF = [id(7, 1), id(7, 2), id(7, 3)] as const;
export const DEVICES = [id(8, 1), id(8, 2), id(8, 3)] as const;
export const SHIFT = id(9, 1);
export const TABLES = [
  { id: id(2, 1), label: 'Mesa 1' },
  { id: id(2, 2), label: 'Mesa 2' },
  { id: id(2, 3), label: 'Terraza ñ' },
] as const;

/** 14:00 in Mexico City on the day of the tests. */
export const T0 = Date.UTC(2026, 11, 1, 20, 0, 0);

export const GROUPS: ModifierGroup[] = [
  {
    id: id(4, 1),
    name: 'Tortilla',
    min_select: 1,
    max_select: 1,
    version: 1,
    options: [
      { id: id(5, 1), name: 'Maíz', sort_order: 1 },
      { id: id(5, 2), name: 'Harina', price_delta: centavos(300), sort_order: 2 },
    ],
  },
  {
    id: id(4, 2),
    name: 'Extras',
    min_select: 0,
    max_select: 3,
    version: 1,
    options: [
      { id: id(5, 3), name: 'Queso', price_delta: centavos(1500), sort_order: 1 },
      { id: id(5, 4), name: 'Sin cebolla', price_delta: centavos(0), sort_order: 2 },
      { id: id(5, 5), name: 'Piña', price_delta: centavos(-200), sort_order: 3 },
    ],
  },
];

function item(n: number, name: string, price: number, more: Partial<MenuItem> = {}): MenuItem {
  return {
    id: id(3, n),
    category_id: id(6, 1),
    kind: 'dish',
    name,
    price: centavos(price),
    tax_rate: decimal('0.16'),
    station_id: id(6, 9),
    version: 1,
    ...more,
  };
}

// Some have a short name for the kitchen ticket, one has a blank one (it is sold with none).
export const ITEMS: MenuItem[] = [
  item(1, 'Taco al pastor', 2800, {
    short_name: 'PASTOR',
    modifier_group_ids: [id(4, 1), id(4, 2)],
  }),
  item(2, 'Gringa', 6500, { short_name: 'GRINGA ñ', modifier_group_ids: [id(4, 2)] }),
  item(3, 'Agua de jamaica', 3000, { kind: 'drink', station_id: null, short_name: '  ' }),
  item(4, 'Carnitas por kilo', 38000, { tax_rate: decimal('0') }),
  item(5, 'Cerveza', 4500, { kind: 'drink', tax_rate: decimal('0.08'), short_name: null }),
];

/** One thing a person does. The numbers pick what, to which line or check, and with what. */
export interface Move {
  what: number;
  a: number;
  b: number;
  c: number;
  /** Milliseconds this device's clock moves forward before the move. 0 makes ties. */
  wait: number;
}

const WAITS = [0, 0, 1, 1, 2, 5, 1000, 61_000];
const NOTES = ['sin cebolla', 'para llevar ñ', 'bien dorado 😀', 'ｅxtra', 'a', 'b', '   ', null];
const QTYS = ['1', '1', '2', '3', '0.5', '1.275', '0.350'];
const METHODS: PaymentMethod[] = ['cash', 'card', 'transfer', 'voucher', 'other'];
// What people do most is add dishes; closing comes last and rarely, or little else would run.
const WHAT = [
  ...[0, 0, 0, 0, 0, 0, 0], // add a dish
  ...[5, 5, 7, 7, 8], // void, send
  ...[9, 9, 10, 11, 11, 12, 13, 13, 14, 15], // discounts, table, guests, note, waiter, channel
  ...[16, 16, 16, 17, 17, 18], // the split
  ...[19, 19, 19, 21, 21], // pay, reverse
  ...[22, 23], // close or cancel, reopen
  ...[24, 24], // a ticket failed, went to another printer or was printed again
  ...[25, 25, 25, 26, 26, 27, 27, 27], // one more of a dish, another in its place, taken off
  ...[28], // a table opened by mistake
];

export const aMove: fc.Arbitrary<Move> = fc.record({
  what: fc.constantFrom(...WHAT),
  a: fc.nat(999),
  b: fc.nat(999),
  c: fc.nat(999),
  wait: fc.constantFrom(...WAITS),
});

function pick<T>(items: readonly T[], n: number): T | undefined {
  return items[n % Math.max(items.length, 1)];
}

/** A pretend device: who uses it and what time it thinks it is. */
export interface Device {
  actor: Actor & { now: number };
}

export function device(n: number, startMs = T0): Device {
  return { actor: { by: STAFF[n] ?? STAFF[0], deviceId: DEVICES[n] ?? DEVICES[0], now: startMs } };
}

export function open(on: Device, folio = 'A-0001'): Order {
  return openOrder(
    { location: LOCATION, folio, channel: 'dine_in', table: TABLES[0], guests: 2 },
    on.actor,
  );
}

function reason(move: Move) {
  return {
    reasonCode: pick(['wrong_item', 'customer_left', 'promo'], move.c) ?? 'promo',
    note: pick(NOTES, move.b) ?? null,
    authorizedBy: move.c % 3 === 0 ? STAFF[2] : null,
  };
}

function discount(move: Move) {
  const kind = move.b % 4;
  if (kind === 0) return null;
  if (kind === 1) {
    return {
      kind: 'percent' as const,
      percent: decimal(pick(['10', '50', '33.3333', '100'], move.c) ?? '10'),
      ...reason(move),
    };
  }
  if (kind === 2)
    return { kind: 'amount' as const, amount: centavos(500 + (move.c % 7) * 250), ...reason(move) };
  return { kind: 'courtesy' as const, ...reason(move) };
}

/** A dish as a person asks for it: which, with what options, how many, for whom. */
function dishAsked(
  order: Order,
  move: Move,
  dish: MenuItem | undefined = pick(ITEMS, move.a),
): LineInput | null {
  const checks = order.checks.filter((check) => check.in_split !== false);
  if (dish === undefined) return null;
  const wantsGroups = dish.modifier_group_ids ?? [];
  const options: { optionId: string; qty?: number }[] = [];
  if (wantsGroups.includes(id(4, 1))) options.push({ optionId: id(5, 1 + (move.b % 2)) });
  if (wantsGroups.includes(id(4, 2)) && move.c % 3 !== 0) {
    options.push({ optionId: id(5, 3 + (move.c % 3)), qty: 1 + (move.b % 2) });
  }
  const check = pick(checks, move.c);
  return {
    item: dish,
    groups: GROUPS,
    options,
    qty: decimal(pick(QTYS, move.b) ?? '1'),
    note: pick(NOTES, move.c) ?? null,
    seat: move.b % 5 === 0 ? null : 1 + (move.b % 4),
    ...(check === undefined || move.a % 2 === 0 ? {} : { checkId: check.id }),
  };
}

function oneMove(order: Order, move: Move, actor: Actor): Order {
  const lines = order.lines ?? [];
  const checks = order.checks.filter((check) => check.in_split !== false);
  const line = pick(lines, move.a);
  switch (move.what) {
    case 0:
    case 1:
    case 2:
    case 3:
    case 4: {
      const asked = dishAsked(order, move);
      return asked === null ? order : addLine(order, asked, actor);
    }
    case 25: {
      // One more tap on a dish: joined with the lines like it that were not sent. Few choices
      // of dish and none of note or seat, so that taps do meet a line like them.
      const dish = pick(ITEMS, move.a % 3) ?? ITEMS[0];
      if (dish === undefined) return order;
      const wantsGroups = dish.modifier_group_ids ?? [];
      return addLine(
        order,
        {
          item: dish,
          groups: GROUPS,
          options: wantsGroups.includes(id(4, 1)) ? [{ optionId: id(5, 1) }] : [],
          qty: decimal(pick(['1', '1', '2'], move.b) ?? '1'),
          merge: true,
        },
        actor,
      );
    }
    case 26: {
      // Another line in the place of one: another quantity, other options, another note.
      // Most often the same dish (that is what "Editar" does), sometimes another.
      if (line === undefined) return order;
      const sameDish = ITEMS.find((each) => each.id === line.menu_item_id);
      const asked = dishAsked(order, move, move.c % 4 === 0 ? undefined : sameDish);
      if (asked === null) return order;
      return replaceLine(order, line.id, { ...asked, merge: move.b % 2 === 0 }, actor);
    }
    case 27:
      return line === undefined ? order : removeLine(order, line.id, actor);
    case 28:
      return cancelIfEmpty(order, reason(move), actor);
    case 5:
    case 6:
      if (line === undefined) return order;
      return voidLine(order, line.id, { ...reason(move), wasPrepared: move.b % 2 === 0 }, actor);
    case 7:
      return sendLines(order, undefined, actor);
    case 8:
      return line === undefined ? order : sendLines(order, [line.id], actor);
    case 9:
      return line === undefined ? order : setLineDiscount(order, line.id, discount(move), actor);
    case 10:
      return setOrderDiscount(order, discount(move), actor);
    case 11:
      return moveToTable(order, move.a % 4 === 3 ? null : (pick(TABLES, move.a) ?? null), actor);
    case 12:
      return setGuests(order, move.a % 5 === 0 ? null : 1 + (move.a % 8), actor);
    case 13:
      return setOrderNote(order, pick(NOTES, move.a) ?? null, actor);
    case 14:
      return assignTo(order, pick(STAFF, move.a) ?? STAFF[0], actor);
    case 15:
      return setChannel(
        order,
        pick(['dine_in', 'takeout', 'counter', 'delivery'] as const, move.a) ?? 'dine_in',
        actor,
      );
    case 16: {
      const moving = lines.filter((_, index) => (index + move.a) % 2 === 0).map((each) => each.id);
      const to = pick(checks, move.b);
      return moveLines(
        order,
        moving,
        move.c % 2 === 0 || to === undefined
          ? { newCheck: { label: pick(NOTES, move.c) ?? null } }
          : { checkId: to.id },
        actor,
      );
    }
    case 17:
      return splitEqually(order, 2 + (move.a % 3), actor);
    case 18:
      return unsplit(order, actor);
    case 19:
    case 20: {
      const check = pick(order.checks, move.a);
      if (check === undefined || check.totals.due <= 0) return order;
      // Pay all of it, or (sometimes) half: the tests may do arithmetic, the app may not.
      const amount = centavos(
        move.b % 3 === 0 ? Math.ceil(check.totals.due / 2) : check.totals.due,
      );
      const method = pick(METHODS, move.c) ?? 'cash';
      const tip = centavos((move.c % 4) * 500);
      return addPayment(
        order,
        {
          checkId: check.id,
          shiftId: SHIFT,
          method,
          amount,
          tip,
          ...(method === 'cash' ? { tendered: centavos(amount + tip + (move.b % 3) * 1000) } : {}),
          reference: method === 'card' ? '4242' : null,
        },
        actor,
      );
    }
    case 21: {
      const payment = pick(order.payments ?? [], move.a);
      return payment === undefined ? order : reversePayment(order, payment.id, reason(move), actor);
    }
    case 22:
      return move.a % 3 === 0 ? cancelOrder(order, reason(move), actor) : closeOrder(order, actor);
    case 24: {
      const kind = pick(['print_failed', 'print_rerouted', 'reprinted'] as const, move.a);
      const ticket = pick(['kitchen', 'precheck', 'receipt'] as const, move.b) ?? 'kitchen';
      if (kind === undefined) return order;
      return recordTicket(
        order,
        kind,
        {
          ticket,
          stationId: ticket === 'kitchen' ? id(6, 9) : null,
          lineIds: ticket === 'kitchen' && line !== undefined ? [line.id] : [],
          checkId: ticket === 'kitchen' ? null : (pick(order.checks, move.c)?.id ?? null),
          printer: pick(['Cocina', 'Barra ñ', null], move.c) ?? null,
          fromPrinter: kind === 'print_rerouted' ? 'Cocina' : null,
          reason: kind === 'print_failed' ? (pick(['paper_out', 'offline'], move.b) ?? null) : null,
        },
        actor,
      );
    }
    default:
      return reopenOrder(order, reason(move), actor);
  }
}

/**
 * Plays the moves on the order, one after another, on this device's clock. A move the rules
 * refuse (a line on a closed order, a payment above what is due) changes nothing, as in the
 * app. Anything else that goes wrong is a failure of the test.
 */
export function play(order: Order, moves: readonly Move[], on: Device): Order {
  let current = order;
  for (const move of moves) {
    on.actor.now += move.wait;
    try {
      current = oneMove(current, move, on.actor);
    } catch (error) {
      if (!isPosError(error) || error.code === 'invalid') throw error;
    }
  }
  return current;
}
