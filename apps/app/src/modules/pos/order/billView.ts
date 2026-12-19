import type { Centavos, DecimalString, Order, OrderLine } from '@tamal/api-client';
import { tipSuggestions } from '@tamal/money';

/** One dish of the bill on screen: what the waiter shows the guest. */
export interface BillRow {
  id: string;
  name: string;
  qty: DecimalString;
  menuItemId: string;
  /** The line's own amount, as the order carries it; nothing is added up here. */
  gross: Centavos;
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
  return {
    seq: check === undefined ? null : check.seq,
    rows: lines.map((line) => ({
      id: line.id,
      name: line.name,
      qty: line.qty,
      menuItemId: line.menu_item_id,
      gross: line.amounts.gross,
    })),
    subtotal: totals.subtotal,
    discount: totals.discount,
    tax: totals.tax,
    total: totals.total,
    tips: tipSuggestions(totals.total, tipPercents),
  };
}
