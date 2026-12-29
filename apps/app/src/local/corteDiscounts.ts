import type { Centavos, DiscountItem, Order, OrderLine, ReasonTotal } from '@tamal/api-client';
import { discountAmount } from '@tamal/money';

/**
 * #1800 (proposed, recommended default "descuentos-en-corte"): the corte's discounts, one row each,
 * as the server lists them (`tamal_pos_core.corte_discounts`): each discount of the shift's closed
 * tickets that is not a dish's courtesy (a percent or amount off a live line, and the whole bill's),
 * with the bill, the reason, who gave it, who allowed it and when. A line's row is its own part; the
 * bill's is what it shared out over the live lines (their discount less their own parts), so the
 * rows and the courtesies add up to `discounts`. Pure functions of the documents; the shared corte
 * vectors keep the two equal.
 */

const MAX = BigInt(Number.MAX_SAFE_INTEGER);

function within(total: bigint): Centavos {
  return Number(total < 0n ? 0n : total > MAX ? MAX : total) as Centavos;
}

function counts(line: OrderLine): boolean {
  return line.void == null && line.superseded_by == null;
}

/** What a line's own discount takes off it (the totals engine's own part), 0 with none. */
function ownPart(line: OrderLine): Centavos {
  return discountAmount(line.amounts.gross, line.discount, line.qty);
}

/** As text, like the server's `str` compare. */
function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Each discount of `closed` that is not a dish's courtesy, by instant, then order, then line. */
export function discountItems(closed: readonly Order[]): DiscountItem[] {
  const rows: DiscountItem[] = [];
  for (const order of closed) {
    const live = (order.lines ?? []).filter(counts);
    const bill = { order_id: order.id, folio: order.folio, table_label: order.table_label ?? null };
    for (const line of live) {
      const off = line.discount;
      if (off == null || off.kind === 'courtesy') continue;
      rows.push({
        ...bill,
        line_id: line.id,
        name: line.name,
        kind: off.kind,
        percent: off.percent ?? null,
        amount: ownPart(line),
        reason_code: off.reason_code,
        note: off.note ?? null,
        by: off.by,
        authorized_by: off.authorized_by ?? null,
        at: off.at,
      });
    }
    const whole = order.discount;
    if (whole == null) continue;
    let shared = 0n;
    for (const line of live) shared += BigInt(line.amounts.discount) - BigInt(ownPart(line));
    rows.push({
      ...bill,
      line_id: null,
      name: null,
      kind: whole.kind,
      percent: whole.percent ?? null,
      amount: within(shared),
      reason_code: whole.reason_code,
      note: whole.note ?? null,
      by: whole.by,
      authorized_by: whole.authorized_by ?? null,
      at: whole.at,
    });
  }
  return rows.sort(
    (a, b) =>
      Date.parse(a.at) - Date.parse(b.at) ||
      byText(a.order_id, b.order_id) ||
      byText(a.line_id ?? '', b.line_id ?? ''),
  );
}

/** Every row summed by reason (each sum within the cap), the biggest first, then the code. */
export function reasonTotals(
  rows: readonly { reason_code: string; amount: Centavos }[],
): ReasonTotal[] {
  const counted = new Map<string, { count: number; amount: bigint }>();
  for (const row of rows) {
    const seen = counted.get(row.reason_code) ?? { count: 0, amount: 0n };
    counted.set(row.reason_code, {
      count: seen.count + 1,
      amount: seen.amount + BigInt(row.amount),
    });
  }
  return [...counted.entries()]
    .map(([reason_code, { count, amount }]) => ({ reason_code, count, amount: within(amount) }))
    .sort((a, b) => b.amount - a.amount || byText(a.reason_code, b.reason_code));
}
