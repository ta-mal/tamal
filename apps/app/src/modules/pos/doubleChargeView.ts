import type { Order } from '@tamal/api-client';
import { chargedOf, type DoubleCharge, doubleCharges } from '../../local/doubleCharge';
import { stampNow } from '../../local/serverClock';
import { whyNotUndo } from '../../local/undoCharge';
import { formatCentavos, S } from '../../strings';
import { clockOf } from './order/clock';
import { firstNameOf } from './order/senders';
import { orderTitle } from './orders';

const T = S.pos.pay.double;

/**
 * TM-2151 (proposed, recommended default (waiter loop r130)): what the tablets say about a check
 * charged twice (`local/doubleCharge.ts`), worked out from the bills this tablet holds, so it is
 * the same on every tablet and goes by itself once the extra payment is taken back.
 */
export interface DoubleChargeRow {
  order: Order;
  charge: DoubleCharge;
  /** "Mesa 4", or the order's name for one with no table. */
  label: string;
}

/** Every extra payment of `orders`, oldest first. */
export function doubleChargeRows(orders: readonly Order[]): DoubleChargeRow[] {
  const rows: DoubleChargeRow[] = [];
  for (const order of orders) {
    for (const charge of doubleCharges(order))
      rows.push({ order, charge, label: orderTitle(order) });
  }
  return rows.sort(
    (a, b) => Date.parse(a.charge.payment.created_at) - Date.parse(b.charge.payment.created_at),
  );
}

/** The extra payments this person took on this tablet: hers to take back. */
export function myDoubleCharges(
  rows: readonly DoubleChargeRow[],
  staffId: string,
  deviceId: string,
): DoubleChargeRow[] {
  return rows.filter(
    ({ charge }) => charge.payment.created_by === staffId && charge.payment.device_id === deviceId,
  );
}

function firstOf(names: ReadonlyMap<string, string>, staffId: string): string | null {
  const name = firstNameOf(names.get(staffId) ?? '');
  return name === '' ? null : name;
}

/**
 * What "Deshacer mi cobro" says once the undo is saved, from the bill `closeAgain` returned: done
 * when it closed again; otherwise (someone changed it meanwhile: the first payment reversed, a
 * third tablet, a QR checkout) an error saying it is still open. Cash says to hand it back either
 * way: the payment is reversed.
 */
export function undoOutcome(
  row: DoubleChargeRow,
  after: Order,
): { done: string; error: null } | { done: null; error: string } {
  const cash = row.charge.payment.method === 'cash';
  return after.status === 'closed'
    ? { done: T.done(row.label, formatCentavos(chargedOf(row.charge)), cash), error: null }
    : { done: null, error: T.stillOpen(row.label, cash) };
}

/** What the person who took the extra payment reads. */
export function noticeOf(
  row: DoubleChargeRow,
  names: ReadonlyMap<string, string>,
  // TM-2153: now on the clock the payment's `created_at` is stamped on, not the tablet's own
  nowMs: number = stampNow(),
  timeZone: string | null = null,
): { title: string; body: string; cash: string | null; canUndo: boolean } {
  const { charge, order } = row;
  return {
    title: T.title(row.label),
    body: T.body(
      firstOf(names, charge.first.created_by),
      clockOf(charge.first.created_at, timeZone),
      formatCentavos(chargedOf(charge)),
    ),
    cash: charge.payment.method === 'cash' ? T.cash : null,
    // The charger's own undo (#1287), by its rules and window; past it a manager reverses it.
    // TODO: #2163 own wording when the undo is refused as not_last (same instant, three tablets).
    canUndo: whyNotUndo(order, charge.payment.id, charge.payment.created_by, nowMs) === null,
  };
}

/** Alertas: "Mesa 4 cobrada dos veces · $130.00 de más", and who charged. */
export function alertOf(
  row: DoubleChargeRow,
  names: ReadonlyMap<string, string>,
): { line: string; who: string } {
  return {
    line: T.alertLine(row.label, formatCentavos(chargedOf(row.charge))),
    who: T.alertWho(
      firstOf(names, row.charge.first.created_by),
      firstOf(names, row.charge.payment.created_by),
    ),
  };
}

/**
 * Caja: the extra payments taken into this drawer, by the person who took each, so the cashier
 * knows why the count may be off until they are taken back.
 */
export function corteLines(
  orders: readonly Order[],
  shiftId: string,
  names: ReadonlyMap<string, string>,
): { key: string; text: string }[] {
  return doubleChargeRows(orders)
    .filter(({ charge }) => charge.payment.shift_id === shiftId)
    .map((row) => ({
      key: row.charge.payment.id,
      text: T.corteLine(
        firstOf(names, row.charge.payment.created_by),
        row.label,
        formatCentavos(chargedOf(row.charge)),
      ),
    }))
    .sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
}
