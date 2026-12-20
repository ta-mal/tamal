import type { Centavos, DecimalString, Order, OrderLine } from '@tamal/api-client';
import { creditShares, tipSuggestions } from '@tamal/money';
import { isSent } from '../orders';

/** One dish of the bill on screen: what the waiter shows the guest. */
export interface BillRow {
  id: string;
  name: string;
  qty: DecimalString;
  menuItemId: string;
  /** The line's own amount, as the order carries it; nothing is added up here. */
  gross: Centavos;
  /** The modifiers that cost something, as the paper bill lists them ("2 x Queso"). */
  extras: string[];
  /** #1214: the kitchen has not received this dish; the bill says so. */
  unsent: boolean;
}

export interface BillView {
  /** Null for the whole order, else the check's number in a split. */
  seq: number | null;
  rows: BillRow[];
  /** Every figure below is one the order or the check already carries. */
  subtotal: Centavos;
  discount: Centavos;
  tax: Centavos;
  total: Centavos;
  /** An equal part's bill also says what the whole table comes to; null otherwise. */
  tableTotal: Centavos | null;
  /** "Parte 2 de 3" for a check of an equal split; null otherwise. */
  part: { part: number; parts: number } | null;
  /**
   * #1058: what another check's payment covers of this check, as `creditShares` says (the rule
   * Cobrar uses): what this check already holds paid (null when nothing), the credit and what
   * is left to pay.
   */
  credit: { paid: Centavos | null; taken: Centavos; due: Centavos } | null;
  tips: { percent: DecimalString; amount: Centavos }[];
}

const live = (line: OrderLine): boolean => line.void == null && line.superseded_by == null;

/**
 * #1131 (ERMO decided 2026-12-19): the bill as the guest sees it on the tablet. The same rules
 * as the printed bill (`@tamal/tickets` `billTicket`): a check of a split shows the dishes it
 * owns (all of them in an equal split) and its own totals, and the tips are `@tamal/money`'s
 * `tipSuggestions` of the total, never arithmetic on screen.
 */
export function billView(
  order: Order,
  checkId: string | undefined,
  tipPercents: readonly DecimalString[],
): BillView {
  const check = checkId === undefined ? undefined : order.checks.find((c) => c.id === checkId);
  const equal = order.split_mode === 'equal';
  const all = (order.lines ?? []).filter(live);
  const lines =
    check === undefined || equal ? all : all.filter((line) => line.check_id === check.id);
  const totals = check === undefined ? order.totals : check.totals;
  const share = check === undefined ? undefined : creditShares(order.checks).get(check.id);
  return {
    seq: check === undefined ? null : check.seq,
    rows: lines.map((line) => ({
      id: line.id,
      name: line.name,
      qty: line.qty,
      menuItemId: line.menu_item_id,
      gross: line.amounts.gross,
      unsent: !isSent(line),
      extras: (line.modifiers ?? [])
        .filter((m) => m.price_delta !== undefined && m.price_delta !== 0)
        .map((m) => `${m.qty !== undefined && m.qty > 1 ? `${String(m.qty)} x ` : ''}${m.name}`),
    })),
    subtotal: totals.subtotal,
    discount: totals.discount,
    tax: totals.tax,
    total: totals.total,
    tableTotal: check !== undefined && equal ? order.totals.total : null,
    part: check?.equal_part ? { part: check.equal_part.part, parts: check.equal_part.parts } : null,
    credit:
      share === undefined || share.taken <= 0
        ? null
        : {
            paid: totals.paid > 0 ? totals.paid : null,
            taken: share.taken as Centavos,
            due: share.net as Centavos,
          },
    tips: tipSuggestions(totals.total, tipPercents),
  };
}
