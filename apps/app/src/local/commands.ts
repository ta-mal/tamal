import type {
  CashMovement,
  Centavos,
  DecimalString,
  DenominationCount,
  ModifierGroup,
  Order,
  OrderChannel,
  PaymentMethod,
  Shift,
} from '@tamal/api-client';
import {
  type Actor,
  addLine,
  addPayment,
  assignTo,
  cancelIfEmpty,
  cancelOrder,
  cashCorrection,
  cashMovement,
  type CashMovementInput,
  closeOrder,
  closeShift,
  type CorrectionInput,
  type DiscountInput,
  type LineInput,
  moveLines,
  type MoveTarget,
  moveToTable,
  openOrder,
  openShift,
  PosError,
  type Reason,
  recordPrint,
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
  type TicketEvent,
  unsplit,
  type VoidLine,
  voidLine,
} from '@tamal/pos-documents';
import type { Location } from '@tamal/api-client';
import { type Core, firstRow, tags, type Tx } from './core';
import { type DeviceIdentity, ensureDevice, nextFolio } from './device';
import { catalogItem, deviceShift, readState, shiftCashReport } from './queries';
import {
  expectRev,
  insertCashMovement,
  insertOrder,
  insertShift,
  markPending,
  putPayments,
  stored,
  updateOrder,
  updateShift,
} from './rows';

/**
 * The write layer: the one way to create or change an order, a shift or a cash movement.
 *
 *   const pos = local.actingAs(staffId);
 *   const order = await pos.openOrder({ channel: 'dine_in', tableId });
 *   await pos.addLine(order.id, { menuItemId, options: [{ optionId }] });
 *
 * Each command is one step: it reads the document, applies the change with the functions of
 * `@tamal/pos-documents` (which make the ids, set the clocks, order the lines and compute the
 * amounts), and saves the result, its copies in the columns and its row in the outbox in one
 * transaction. Then it tells the queries that depend on it. A command either did all of that
 * or threw and did nothing.
 *
 * A screen gives ids and what the person chose, never a price, a name or an amount it worked
 * out: the command copies those from the menu on the device. What it throws is a `PosError`
 * with a `code` (`@tamal/pos-documents`): a rule the person can act on, or `invalid` for a bug.
 *
 * It resolves once the change is on the disk, with the document as it now is.
 */
export interface PosCommands {
  // Orders
  openOrder(input: OpenOrderInput): Promise<Order>;
  addLine(orderId: string, input: AddLineInput): Promise<Order>;
  /**
   * Puts another line in the place of one that was not sent: a new quantity, other options,
   * another note or seat. One step: the order never shows both lines, or neither.
   */
  replaceLine(orderId: string, lineId: string, input: AddLineInput): Promise<Order>;
  /** Takes a line that was not sent off the order. No reason, no manager: nobody made it. */
  removeLine(orderId: string, lineId: string): Promise<Order>;
  /** Cancels a line a station received, with a reason. An unsent line: `removeLine`. */
  voidLine(orderId: string, lineId: string, input: VoidLine): Promise<Order>;
  /** Marks lines as sent to their station. Left out: every line not sent yet. */
  sendLines(orderId: string, lineIds?: readonly string[]): Promise<Order>;
  setLineDiscount(orderId: string, lineId: string, discount: DiscountInput | null): Promise<Order>;
  setOrderDiscount(orderId: string, discount: DiscountInput | null): Promise<Order>;
  /** To a table of the floor, or with `null` to none. */
  moveToTable(orderId: string, tableId: string | null): Promise<Order>;
  setGuests(orderId: string, guests: number | null): Promise<Order>;
  setOrderNote(orderId: string, note: string | null): Promise<Order>;
  assignTo(orderId: string, staffId: string): Promise<Order>;
  setChannel(orderId: string, channel: OrderChannel): Promise<Order>;
  moveLines(orderId: string, lineIds: readonly string[], target: MoveTarget): Promise<Order>;
  splitEqually(orderId: string, parts: number): Promise<Order>;
  unsplit(orderId: string): Promise<Order>;
  addPayment(orderId: string, input: AddPaymentInput): Promise<Order>;
  reversePayment(orderId: string, paymentId: string, reason: Reason): Promise<Order>;
  closeOrder(orderId: string): Promise<Order>;
  cancelOrder(orderId: string, reason: Reason): Promise<Order>;
  /**
   * Cancels an order nothing came of (no payment, nothing on it, nothing ever sent); any
   * other order comes back as it is. Decided on the saved document, after every tap before it.
   */
  cancelIfEmpty(orderId: string, reason: Reason): Promise<Order>;
  reopenOrder(orderId: string, reason: Reason): Promise<Order>;
  recordPrint(
    orderId: string,
    kind: 'precheck_printed' | 'receipt_printed',
    checkId?: string,
  ): Promise<Order>;
  /**
   * What happened to a ticket on its way to paper: it did not come out, it came out of
   * another printer, or a copy was printed (contract section 5.6). On an order in any status.
   * The printing service calls it (`printing/trail.ts`); a screen has no reason to.
   */
  recordTicket(
    orderId: string,
    kind: 'print_failed' | 'print_rerouted' | 'reprinted',
    what: TicketEvent,
  ): Promise<Order>;

  // Cash
  /** Opens this device's drawer. One at a time: `shift_already_open` otherwise. */
  openShift(input: { openingFloat: Centavos }): Promise<Shift>;
  /** The count at the end of the shift. The expected cash is worked out here, from the device. */
  closeShift(shiftId: string, input: CloseShiftInput): Promise<Shift>;
  addCashMovement(input: AddCashMovementInput): Promise<CashMovement>;
  correctCashMovement(movementId: string, input: CorrectionInput): Promise<CashMovement>;
}

export interface OpenOrderInput {
  channel: OrderChannel;
  /** A table of the floor on the device. Its label is copied onto the order. */
  tableId?: string | null;
  guests?: number | null;
  note?: string | null;
  /** The waiter it belongs to. Left out: the person opening it. */
  assignedTo?: string;
}

export interface AddLineInput {
  menuItemId: string;
  /** Above 0; a decimal for what is sold by weight. Left out: `"1"`. */
  qty?: DecimalString;
  /** The modifier options taken, by id. */
  options?: readonly { optionId: string; qty?: number }[];
  note?: string | null;
  seat?: number | null;
  /** Left out: the first check of the split. */
  checkId?: string;
  /**
   * Join the unsent lines that are the same thing (dish, price, options, note, seat, check)
   * into one line with the quantities added up. Decided inside the command, on the document
   * as it is on the disk, so fast taps on one dish count every tap.
   */
  merge?: boolean;
}

export interface AddPaymentInput {
  /** Left out: the first check of the split. */
  checkId?: string;
  method: PaymentMethod;
  /** What is applied to the check, without tip and without change. */
  amount: Centavos;
  tip?: Centavos;
  /** Cash handed over: the change is worked out. */
  tendered?: Centavos;
  reference?: string | null;
  /** The drawer it goes to. Left out: this device's open shift. */
  shiftId?: string;
}

export interface CloseShiftInput {
  counted?: readonly DenominationCount[];
  countedCash?: Centavos;
  note?: string | null;
}

export type AddCashMovementInput = Omit<CashMovementInput, 'shiftId'> & {
  /** Left out: this device's open shift. */
  shiftId?: string;
};

// Loading and saving one document --------------------------------------------------------------

interface Loaded<T> {
  doc: T;
  rev: number;
}

async function loadOrder(tx: Tx, id: string): Promise<Loaded<Order>> {
  const row = await firstRow(tx, `SELECT doc, local_rev FROM pos_order WHERE id = ?`, [id]);
  if (row === undefined) throw new PosError('not_found', `order ${id} is not on this device`);
  return { doc: stored('order', row.doc), rev: Number(row.local_rev) };
}

/** Saves a changed order: the document, its columns, its payments and its place in the outbox. */
function saveOrder(tx: Tx, before: Loaded<Order> | null, after: Order): void {
  const rev = (before?.rev ?? 0) + 1;
  if (before === null) tx.add(insertOrder(after, rev));
  else tx.add(expectRev('order', after.id, before.rev), updateOrder(after, rev));
  const payments = putPayments(after, before?.doc);
  tx.add(...payments, ...markPending('order', after.id, rev, tx.nowMs));
  tx.touch(tags.orders, tags.order(after.id), tags.outbox);
  if (payments.length > 0) tx.touch(tags.cash);
}

function saveShift(tx: Tx, before: Loaded<Shift> | null, after: Shift): void {
  const rev = (before?.rev ?? 0) + 1;
  // A shift opened here is whole here: the device sees everything that happens to it.
  if (before === null) tx.add(insertShift(after, rev, true));
  else tx.add(expectRev('shift', after.id, before.rev), updateShift(after, rev));
  tx.add(...markPending('shift', after.id, rev, tx.nowMs));
  tx.touch(tags.shifts, tags.outbox);
}

function saveCashMovement(tx: Tx, movement: CashMovement): void {
  tx.add(
    insertCashMovement(movement, 1),
    ...markPending('cash_movement', movement.id, 1, tx.nowMs),
  );
  tx.touch(tags.cash, tags.outbox);
}

async function locationOf(tx: Tx): Promise<Location> {
  const location = await readState(tx, 'location');
  if (location === null) {
    throw new PosError('device_not_ready', 'the device has no snapshot yet: nothing to sell from');
  }
  return location;
}

async function shiftFor(tx: Tx, shiftId: string | undefined): Promise<Shift> {
  if (shiftId === undefined) {
    const mine = await deviceShift(tx);
    if (mine === null) throw new PosError('no_open_shift', 'this device has no open cash shift');
    return mine;
  }
  const row = await firstRow(tx, `SELECT doc FROM pos_shift WHERE id = ?`, [shiftId]);
  if (row === undefined) throw new PosError('not_found', `shift ${shiftId} is not on this device`);
  const shift = stored('shift', row.doc);
  if (shift.status !== 'open') throw new PosError('shift_closed', 'that cash shift is closed');
  return shift;
}

/** The modifier groups a dish names, in one read. */
async function modifierGroups(tx: Tx, ids: readonly string[]): Promise<ModifierGroup[]> {
  if (ids.length === 0) return [];
  const rows = await tx.query(
    `SELECT doc FROM modifier_group WHERE id IN (${ids.map(() => '?').join(', ')})`,
    ids,
  );
  return rows.map((row) => stored('modifier_groups', row.doc));
}

/** What a screen chose, with the dish and its groups as the menu on the device has them now. */
async function lineInput(tx: Tx, input: AddLineInput): Promise<LineInput> {
  const item = await catalogItem(tx, 'menu_items', input.menuItemId);
  if (item === null) {
    throw new PosError('not_found', `dish ${input.menuItemId} is not on this device`);
  }
  return {
    item,
    groups: await modifierGroups(tx, item.modifier_group_ids ?? []),
    ...(input.options === undefined ? {} : { options: input.options }),
    ...(input.qty === undefined ? {} : { qty: input.qty }),
    note: input.note ?? null,
    seat: input.seat ?? null,
    ...(input.checkId === undefined ? {} : { checkId: input.checkId }),
    ...(input.merge === undefined ? {} : { merge: input.merge }),
  };
}

// The commands ---------------------------------------------------------------------------------

/** The device's identity as last read from the database: it is asked on every command. */
export interface DeviceMemo {
  known: DeviceIdentity | null;
}

export function createCommands(core: Core, staffId: string, memo: DeviceMemo): PosCommands {
  /** One change, with who makes it, on which device and when (the clock is read once). */
  function change<T>(
    work: (tx: Tx, actor: Actor, device: DeviceIdentity) => Promise<T>,
  ): Promise<T> {
    return core.write(async (tx) => {
      // Only what the database already held is remembered, never an identity made in a
      // transaction that may still fail.
      const device = memo.known ?? (await ensureDevice(tx));
      if (tx.pending() === 0) memo.known = device;
      return work(tx, { by: staffId, deviceId: device.deviceId, now: tx.nowMs }, device);
    });
  }

  /** Reads an order, changes it, saves it. A change that changes nothing saves nothing. */
  function onOrder(
    orderId: string,
    apply: (order: Order, actor: Actor, tx: Tx) => Order | Promise<Order>,
  ): Promise<Order> {
    return change(async (tx, actor) => {
      const before = await loadOrder(tx, orderId);
      const after = await apply(before.doc, actor, tx);
      if (after !== before.doc) saveOrder(tx, before, after);
      return after;
    });
  }

  return {
    openOrder: (input) =>
      change(async (tx, actor, device) => {
        const location = await locationOf(tx);
        const table = input.tableId == null ? null : await catalogItem(tx, 'tables', input.tableId);
        if (input.tableId != null && table === null) {
          throw new PosError('not_found', `table ${input.tableId} is not on this device`);
        }
        const order = openOrder(
          {
            location,
            folio: await nextFolio(tx, device),
            channel: input.channel,
            table: table === null ? null : { id: table.id, label: table.label },
            guests: input.guests ?? null,
            note: input.note ?? null,
            ...(input.assignedTo === undefined ? {} : { assignedTo: input.assignedTo }),
          },
          actor,
        );
        saveOrder(tx, null, order);
        return order;
      }),

    addLine: (orderId, input) =>
      onOrder(orderId, async (order, actor, tx) =>
        addLine(order, await lineInput(tx, input), actor),
      ),

    replaceLine: (orderId, lineId, input) =>
      onOrder(orderId, async (order, actor, tx) =>
        replaceLine(order, lineId, await lineInput(tx, input), actor),
      ),

    removeLine: (orderId, lineId) =>
      onOrder(orderId, (order, actor) => removeLine(order, lineId, actor)),

    voidLine: (orderId, lineId, input) =>
      onOrder(orderId, (order, actor) => voidLine(order, lineId, input, actor)),

    sendLines: (orderId, lineIds) =>
      onOrder(orderId, (order, actor) => sendLines(order, lineIds, actor)),

    setLineDiscount: (orderId, lineId, discount) =>
      onOrder(orderId, (order, actor) => setLineDiscount(order, lineId, discount, actor)),

    setOrderDiscount: (orderId, discount) =>
      onOrder(orderId, (order, actor) => setOrderDiscount(order, discount, actor)),

    moveToTable: (orderId, tableId) =>
      onOrder(orderId, async (order, actor, tx) => {
        if (tableId === null) return moveToTable(order, null, actor);
        const table = await catalogItem(tx, 'tables', tableId);
        if (table === null) {
          throw new PosError('not_found', `table ${tableId} is not on this device`);
        }
        return moveToTable(order, { id: table.id, label: table.label }, actor);
      }),

    setGuests: (orderId, guests) =>
      onOrder(orderId, (order, actor) => setGuests(order, guests, actor)),

    setOrderNote: (orderId, note) =>
      onOrder(orderId, (order, actor) => setOrderNote(order, note, actor)),

    assignTo: (orderId, to) => onOrder(orderId, (order, actor) => assignTo(order, to, actor)),

    setChannel: (orderId, channel) =>
      onOrder(orderId, (order, actor) => setChannel(order, channel, actor)),

    moveLines: (orderId, lineIds, target) =>
      onOrder(orderId, (order, actor) => moveLines(order, lineIds, target, actor)),

    splitEqually: (orderId, parts) =>
      onOrder(orderId, (order, actor) => splitEqually(order, parts, actor)),

    unsplit: (orderId) => onOrder(orderId, (order, actor) => unsplit(order, actor)),

    addPayment: (orderId, input) =>
      onOrder(orderId, async (order, actor, tx) => {
        const shift = await shiftFor(tx, input.shiftId);
        return addPayment(
          order,
          {
            shiftId: shift.id,
            method: input.method,
            amount: input.amount,
            ...(input.checkId === undefined ? {} : { checkId: input.checkId }),
            ...(input.tip === undefined ? {} : { tip: input.tip }),
            ...(input.tendered === undefined ? {} : { tendered: input.tendered }),
            reference: input.reference ?? null,
          },
          actor,
        );
      }),

    reversePayment: (orderId, paymentId, reason) =>
      onOrder(orderId, (order, actor) => reversePayment(order, paymentId, reason, actor)),

    closeOrder: (orderId) => onOrder(orderId, (order, actor) => closeOrder(order, actor)),

    cancelOrder: (orderId, reason) =>
      onOrder(orderId, (order, actor) => cancelOrder(order, reason, actor)),

    cancelIfEmpty: (orderId, reason) =>
      onOrder(orderId, (order, actor) => cancelIfEmpty(order, reason, actor)),

    reopenOrder: (orderId, reason) =>
      onOrder(orderId, (order, actor) => reopenOrder(order, reason, actor)),

    recordPrint: (orderId, kind, checkId) =>
      onOrder(orderId, (order, actor) => recordPrint(order, kind, actor, checkId)),

    recordTicket: (orderId, kind, what) =>
      onOrder(orderId, (order, actor) => recordTicket(order, kind, what, actor)),

    openShift: (input) =>
      change(async (tx, actor) => {
        const location = await locationOf(tx);
        if ((await deviceShift(tx)) !== null) {
          throw new PosError('shift_already_open', 'this device already has an open cash shift');
        }
        const shift = openShift({ location, openingFloat: input.openingFloat }, actor);
        saveShift(tx, null, shift);
        return shift;
      }),

    closeShift: (shiftId, input) =>
      change(async (tx, actor) => {
        const row = await firstRow(tx, `SELECT doc, local_rev FROM pos_shift WHERE id = ?`, [
          shiftId,
        ]);
        const cash = await shiftCashReport(tx, shiftId);
        if (row === undefined || cash === null) {
          throw new PosError('not_found', `shift ${shiftId} is not on this device`);
        }
        const before = { doc: stored('shift', row.doc), rev: Number(row.local_rev) };
        const after = closeShift(
          before.doc,
          {
            expectedCash: cash.expected,
            ...(input.counted === undefined ? {} : { counted: input.counted }),
            ...(input.countedCash === undefined ? {} : { countedCash: input.countedCash }),
            note: input.note ?? null,
          },
          actor,
        );
        saveShift(tx, before, after);
        return after;
      }),

    addCashMovement: (input) =>
      change(async (tx, actor) => {
        const shift = await shiftFor(tx, input.shiftId);
        const movement = cashMovement({ ...input, shiftId: shift.id }, actor);
        saveCashMovement(tx, movement);
        return movement;
      }),

    correctCashMovement: (movementId, input) =>
      change(async (tx, actor) => {
        const row = await firstRow(tx, `SELECT doc FROM pos_cash_movement WHERE id = ?`, [
          movementId,
        ]);
        if (row === undefined) {
          throw new PosError('not_found', `cash movement ${movementId} is not on this device`);
        }
        const movement = cashCorrection(stored('cash_movement', row.doc), input, actor);
        saveCashMovement(tx, movement);
        return movement;
      }),
  };
}
