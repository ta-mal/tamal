import type { Centavos, DecimalString, Order, OrderLine } from '@tamal/api-client';
import { billBalance, creditShares, shareParts, tipSuggestions } from '@tamal/money';
import { shareFraction } from '../../../strings';
import { isSent, orderTitle } from '../orders';
import { isWeightLine, wholeQty } from './lines';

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
  /** #1286: the choices that cost nothing ("Maíz", "Sin cebolla"): the guest checks them too. */
  choices: string[];
  /** #1286: the note typed on the dish ("Sin cebolla"); null when none. */
  note: string | null;
  /** #1214: the kitchen has not received this dish; the bill says so. */
  unsent: boolean;
  /**
   * #1618: this check's part of a dish checks share ("½"), `gross` being that part (its share of
   * the total plus its share of the discount, as `@tamal/money` divides it); null otherwise.
   */
  share: string | null;
}

export interface BillView {
  /** #1262: where the guest sits ("Mesa 2", "Para llevar"), shown with the folio. */
  destination: string;
  /**
   * #1262: once something is paid, what is paid and what Cobrar still asks (the rule of
   * `amountLeft`, the figure the order's own total area shows); null while nothing is paid or
   * when `credit` already says it.
   */
  balance: { paid: Centavos; due: Centavos } | null;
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
  /** #1289: a check of a split by seat also holds its part of the dishes with no seat. */
  shared: { checks: number; names: string[]; amount: Centavos } | null;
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
const costs = (m: { price_delta?: number | undefined }): boolean =>
  m.price_delta !== undefined && m.price_delta !== 0;

/**
 * #1262: a dish ordered again in a later round is one row of the bill: same dish, price, tax,
 * options and sent state, whole quantities. The amounts are the lines' own, added whole; a dish
 * sold by weight, or with its own discount, stays a row of its own.
 */
function mergeRows(
  lines: readonly OrderLine[],
  weightItems: ReadonlySet<string> | undefined,
  parts: ReadonlyMap<string, { share: string; gross: Centavos }> = new Map(),
  offMenuItems?: ReadonlySet<string>,
): BillRow[] {
  const rows: BillRow[] = [];
  const at = new Map<string, number>();
  /** When the newest line a row holds was made (#2135). */
  const born = new Map<BillRow, string>();
  for (const line of lines) {
    const part = parts.get(line.id);
    const row: BillRow = {
      id: line.id,
      name: line.name,
      qty: line.qty,
      menuItemId: line.menu_item_id,
      gross: part?.gross ?? line.amounts.gross,
      share: part?.share ?? null,
      unsent: !isSent(line),
      extras: (line.modifiers ?? [])
        .filter(costs)
        .map((m) => `${m.qty !== undefined && m.qty > 1 ? `${String(m.qty)} x ` : ''}${m.name}`),
      choices: (line.modifiers ?? [])
        .filter((m) => !costs(m))
        .map((m) => `${m.qty !== undefined && m.qty > 1 ? `${String(m.qty)} x ` : ''}${m.name}`),
      note: line.note != null && line.note.trim() !== '' ? line.note.trim() : null,
    };
    const whole = wholeQty(line.qty);
    const key =
      whole === null ||
      line.discount != null ||
      part !== undefined ||
      isWeightLine(line, weightItems)
        ? null
        : JSON.stringify([
            // #2135: one dish renamed in the menu is still one row, by item and price
            line.menu_item_id,
            // #1930: dishes not on the menu share one hidden item: the typed name tells them apart
            offMenuItems?.has(line.menu_item_id) === true ? line.name : null,
            line.price,
            line.tax_rate,
            row.unsent,
            row.note,
            (line.modifiers ?? []).map((m) => [m.option_id, m.price_delta ?? 0, m.qty ?? 1]),
          ]);
    const found = key === null ? undefined : at.get(key);
    const into = found === undefined ? undefined : rows[found];
    if (into === undefined) {
      if (key !== null) at.set(key, rows.length);
      rows.push(row);
      born.set(row, line.created_at);
    } else {
      into.qty = String(Number(into.qty) + (whole ?? 0)) as DecimalString;
      into.gross = (into.gross + row.gross) as Centavos;
      // #2135: the row says the dish's newest name (the menu's now, as the newest line took it)
      if (Date.parse(line.created_at) >= Date.parse(born.get(into) ?? line.created_at)) {
        into.name = line.name;
        born.set(into, line.created_at);
      }
    }
  }
  return rows;
}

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
  weightItems?: ReadonlySet<string>,
  /** #1930: the hidden items every dish not on the menu is rung as. */
  offMenuItems?: ReadonlySet<string>,
): BillView {
  const check = checkId === undefined ? undefined : order.checks.find((c) => c.id === checkId);
  const equal = order.split_mode === 'equal';
  const all = (order.lines ?? []).filter(live);
  // #1289: in a split by seat a dish with no seat is no check's own: the bill of a check shows
  // its part of them on one line, what is left of its total after its own dishes.
  const bySeat = order.split_mode === 'by_seat';
  // #1618: a dish some checks share is on the bill of each of them, with that check's part.
  const parts = new Map<string, { share: string; gross: Centavos; total: number }>();
  if (check !== undefined && !equal) {
    // #1695: the dishes the same checks share are one pool, so a check's parts add up to it.
    const pooled = shareParts(order.lines ?? [], order.checks);
    for (const line of all) {
      const part = pooled.get(line.id)?.find((s) => s.checkId === check.id);
      if (part !== undefined) {
        parts.set(line.id, {
          share: shareFraction(part.parts),
          gross: (part.total + part.discount) as Centavos,
          total: part.total,
        });
      }
    }
  }
  const sharedByAll = (l: OrderLine) => l.seat == null && (l.share_check_ids ?? []).length === 0;
  const lines =
    check === undefined || equal
      ? all
      : all.filter((line) =>
          (line.share_check_ids ?? []).length > 0
            ? parts.has(line.id)
            : line.check_id === check.id && !(bySeat && line.seat == null),
        );
  const totals = check === undefined ? order.totals : check.totals;
  const sharedCount = order.checks.filter((c) => c.in_split !== false).length;
  const shared =
    check !== undefined && bySeat && check.in_split !== false && all.some(sharedByAll)
      ? {
          checks: sharedCount,
          // #1429: what the amount is for: the shared dishes' names.
          names: [...new Set(all.filter(sharedByAll).map((l) => l.name))],
          amount: (totals.total -
            lines.reduce(
              (sum, l) => sum + (parts.get(l.id)?.total ?? l.amounts.net),
              0,
            )) as Centavos,
        }
      : null;
  const share = check === undefined ? undefined : creditShares(order.checks).get(check.id);
  const credit =
    share === undefined || share.taken <= 0
      ? null
      : {
          paid: totals.paid > 0 ? totals.paid : null,
          taken: share.taken as Centavos,
          due: share.net as Centavos,
        };
  return {
    destination: orderTitle(order),
    balance: billBalance(order, checkId),
    seq: check === undefined ? null : check.seq,
    rows: mergeRows(lines, weightItems, parts, offMenuItems),
    subtotal: totals.subtotal,
    discount: totals.discount,
    tax: totals.tax,
    total: totals.total,
    tableTotal: check !== undefined && equal ? order.totals.total : null,
    shared,
    part: check?.equal_part ? { part: check.equal_part.part, parts: check.equal_part.parts } : null,
    credit,
    tips: tipSuggestions(totals.total, tipPercents),
  };
}
