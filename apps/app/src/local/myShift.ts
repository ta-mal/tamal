import type { Centavos, Order, PaymentMethod, Shift } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import type { LocalDb } from '../db/types';
import { amountLeft } from '../modules/pos/orders';
import { heldOrders, heldShifts } from './shiftStore';
import { countsAsTicket, saleShiftId } from './shiftRules';
import { qrInReviewIds } from './shiftReport';

/**
 * "Mi turno" (#1245, design 08 section 5.9): one waiter's own numbers for the shift open now,
 * worked out on the device from the orders it holds, by the corte's own rules (`shiftReport.ts`)
 * cut to one person: the waiters' figures add up to the cashier's corte, to the centavo.
 *
 * - Sales: the paid checks (`closed`) that belong to the waiter now (`assigned_to`) and whose sale
 *   counts in an open shift (`saleShiftId`); `totals.total`, which has no tip.
 * - Tips: the live payments, into an open shift, of the waiter's orders (a table still open
 *   included: the tip of a part already paid is theirs), by method. A payment a QR in review
 *   (#950) is no money in hand yet, so it is left out here as in the corte.
 * - Open tables: the waiter's open orders, oldest first, with what each still owes.
 */

// The order of `PaymentMethod` in the contract, as the corte lists them.
const METHOD_ORDER: PaymentMethod[] = ['cash', 'card', 'transfer', 'voucher', 'other', 'qr'];

export interface OpenTable {
  orderId: string;
  tableId: string | null;
  /** The table's label as the order wrote it; null for takeout and quick sales. */
  tableLabel: string | null;
  folio: string;
  channel: Order['channel'];
  openedAt: string;
  total: Centavos;
  /** What it still owes: the whole total, or the rest of a part-paid one (never negative). */
  owed: Centavos;
  /** Part of it is paid already. */
  partPaid: boolean;
}

export interface MyShift {
  /** False when no cash shift is open: there are no sales or tips to show yet. */
  hasShift: boolean;
  sales: Centavos;
  billsPaid: number;
  /** Different tables the waiter had in this shift, open or paid. */
  tablesServed: number;
  tips: Centavos;
  tipsByMethod: { method: PaymentMethod; amount: Centavos }[];
  open: OpenTable[];
  openOwed: Centavos;
  /** The waiter's orders of this shift that only this device holds so far. */
  pendingOrders: number;
}

export interface MyShiftInput {
  orders: readonly Order[];
  /** The shifts the device holds (never a stale one). */
  shifts: readonly Shift[];
  staffId: string;
  locationId: string;
  /** `order_pending`: orders this device changed and the server has not confirmed. */
  pendingOrderIds: ReadonlySet<string>;
}

const ZERO = 0 as Centavos;

export function myShiftOf(input: MyShiftInput): MyShift {
  const { staffId, locationId } = input;
  const shifts = input.shifts.filter((s) => s.location_id === locationId);
  const openShifts = new Set(shifts.filter((s) => s.status === 'open').map((s) => s.id));
  const hasShift = openShifts.size > 0;
  const mine = input.orders.filter(
    (o) => o.location_id === locationId && o.assigned_to === staffId,
  );
  const inReview = qrInReviewIds(mine);

  const openOrders = mine
    .filter((o) => o.status === 'open' && o.merged_into_order_id == null)
    .sort((a, b) => Date.parse(a.opened_at) - Date.parse(b.opened_at) || (a.id < b.id ? -1 : 1));
  const open: OpenTable[] = openOrders.map((o) => ({
    orderId: o.id,
    tableId: o.table_id ?? null,
    tableLabel: o.table_label ?? null,
    folio: o.folio,
    channel: o.channel,
    openedAt: o.opened_at,
    total: o.totals.total,
    owed: (amountLeft(o) ?? Math.max(0, o.totals.due)) as Centavos,
    partPaid: o.totals.paid > 0,
  }));

  const sold = hasShift
    ? mine.filter(
        (o) =>
          o.status === 'closed' &&
          countsAsTicket(o) &&
          openShifts.has(saleShiftId(o, shifts) ?? ''),
      )
    : [];
  const payments = hasShift
    ? mine.flatMap((o) =>
        (o.payments ?? []).filter(
          (p) => p.reversal == null && openShifts.has(p.shift_id) && !inReview.has(p.id),
        ),
      )
    : [];
  const tipsByMethod = METHOD_ORDER.flatMap((method) => {
    const amount = cappedSum(payments.filter((p) => p.method === method).map((p) => p.tip ?? ZERO));
    return amount > 0 ? [{ method, amount }] : [];
  });

  const tables = new Set<string>();
  for (const o of [...openOrders, ...sold]) if (o.table_id != null) tables.add(o.table_id);
  const here = new Set([...openOrders, ...sold].map((o) => o.id));

  return {
    hasShift,
    sales: cappedSum(sold.map((o) => o.totals.total)),
    billsPaid: sold.length,
    tablesServed: tables.size,
    tips: cappedSum(payments.map((p) => p.tip ?? ZERO)),
    tipsByMethod,
    open,
    openOwed: cappedSum(open.map((t) => t.owed)),
    pendingOrders: [...here].filter((id) => input.pendingOrderIds.has(id)).length,
  };
}

/** Reads what `myShiftOf` needs from the device's database. */
export async function readMyShift(db: LocalDb, staffId: string): Promise<MyShift> {
  const [orders, shifts, pending, where] = await Promise.all([
    heldOrders(db),
    heldShifts(db),
    db.query(`SELECT order_id AS id FROM order_pending`),
    db.query(`SELECT value FROM local_state WHERE key = 'location_id'`),
  ]);
  const locationId = String(where[0]?.value ?? '');
  return myShiftOf({
    orders,
    shifts,
    staffId,
    locationId,
    pendingOrderIds: new Set(pending.map((row) => String(row.id))),
  });
}
