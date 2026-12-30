import type {
  BaseUnit,
  PurchaseOrder,
  PurchaseOrderLine,
  ReorderLine,
  ReorderSuggestions,
  Supplier,
} from '@tamal/api-client';
import {
  big,
  type Bought,
  divide,
  inUnit,
  type Item,
  micro,
  ONE,
  qtyText,
  shownUnit,
  toBase,
  typedCents,
  unitsOf,
  wire,
} from '../inventory/rules';
import { PURCHASING_ES as T } from './purchasingStrings';

/** What is ordered and what comes of it, with no screen. Quantities are whole millionths. */

/** An amount as it is typed. */
export interface Typed {
  qty: string;
  unit: string;
}

/* ---- to order ---- */

/** One thing to ask a supplier for. */
export interface Ask {
  item: Item;
  /** What the server says is missing; blank when it is not under its minimum. */
  start: Typed;
}
/** `id` is null for what nobody says who sells. */
export interface Seller {
  id: string | null;
  name: string;
  asks: Ask[];
}

/** The unit it is bought by: its usual pack, or the kilo, the litre or the piece. */
export const usual = ({ ingredient, unit }: Item): string =>
  shownUnit(ingredient.purchase_units?.find((u) => u.is_default === true)?.name ?? big(unit));

export const blank = (item: Item): Ask => ({ item, start: { qty: '', unit: usual(item) } });

/** By the pack it is bought in; loose, by the kilo, the litre or the whole piece. */
function proposed(line: ReorderLine, { ingredient, unit }: Item): Typed {
  const packs = line.suggested_purchase;
  if (packs && ingredient.purchase_units?.some((u) => u.name === packs.unit_name))
    return { qty: wire(micro(packs.qty) ?? 0n), unit: shownUnit(packs.unit_name) };
  const need = micro(line.suggested_qty) ?? 0n;
  const whole = unit === 'pza' ? ((need + ONE - 1n) / ONE) * ONE : need; // nobody sells half a piece
  return inUnit(ingredient, whole, [big(unit)]);
}

/** Who has something missing first, as the server sorts them; then the rest, and nobody last. */
export function sellersOf(
  suggestions: ReorderSuggestions,
  suppliers: readonly Supplier[],
  items: readonly Item[],
): Seller[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const missing = new Set(suggestions.groups.flatMap((g) => g.lines.map((l) => l.ingredient_id)));
  const seller = (id: string | null, name: string): Seller => {
    const short = suggestions.groups.find((g) => (g.supplier_id ?? null) === id)?.lines ?? [];
    const theirs = items.filter(
      (i) => id !== null && i.ingredient.default_supplier_id === id && !missing.has(i.id),
    );
    return {
      id,
      name,
      asks: [
        ...short.flatMap((line) => {
          const item = byId.get(line.ingredient_id);
          return item === undefined ? [] : [{ item, start: proposed(line, item) }];
        }),
        ...theirs.map(blank),
      ],
    };
  };
  const first = suggestions.groups.flatMap((g) =>
    g.supplier_id == null ? [] : [{ id: g.supplier_id, name: g.supplier_name ?? '' }],
  );
  const rest = suppliers.filter((s) => s.is_active !== false && !first.some((f) => f.id === s.id));
  return [
    ...[...first, ...rest].map((s) => seller(s.id, s.name)),
    seller(null, T.pedir.sinProveedor),
  ];
}

/** What is ordered and still to come, by ingredient, in the base unit. */
export function comingOf(orders: readonly PurchaseOrder[]): ReadonlyMap<string, bigint> {
  const coming = new Map<string, bigint>();
  for (const { ingredient_id: id, pending_base } of orders.flatMap((o) => o.lines))
    coming.set(id, (coming.get(id) ?? 0n) + (micro(pending_base) ?? 0n));
  return coming;
}

export interface Row extends Typed {
  item: Item;
}
/** Centavos, without IVA; null when one of them has no cost: the sum would say less than it is. */
export function totalOf(rows: readonly Row[]): number | null {
  let sum = 0n;
  for (const { item, qty, unit } of rows) {
    const base = toBase(item.ingredient, qty, unit);
    const cost = micro(item.ingredient.current_cost);
    if (base === null || cost === null) return null;
    sum += divide(base * cost * 100n, ONE * ONE);
  }
  return rows.length === 0 ? null : Number(sum);
}

/** The message to the supplier, as the server writes it (`share_text_es`), with what is on screen. */
export function shareText(greeting: string, rows: readonly Row[]): string {
  const said = rows.map(({ item, qty, unit }) => {
    const base = toBase(item.ingredient, qty, unit);
    const inside =
      base !== null && !unitsOf(item.unit).includes(unit) ? ` (${qtyText(base, item.unit)})` : '';
    return `- ${T.unidad(qty, unit)} de ${item.name}${inside}`;
  });
  return [greeting, '', ...said, '', 'Gracias.'].join('\n');
}

/* ---- what comes ---- */

/** What came of one line, as typed. An empty `qty` did not come. */
export interface Arrival extends Typed {
  paid: string;
  iva: boolean;
}

/** All that is pending, in the unit it was ordered by. */
export function arrivalOf(line: PurchaseOrderLine, goods: Bought, iva: boolean): Arrival {
  const pending = micro(line.pending_base) ?? 0n;
  // a pack that holds something else since then is not the one that was ordered
  const same = toBase(goods, line.qty, line.unit) === micro(line.qty_base);
  const units = [...(same ? [line.unit] : []), big(line.base_unit)];
  const { qty, unit } = inUnit(goods, pending, units);
  return { qty, unit: shownUnit(unit), paid: '', iva };
}

/** What is wrong with a line; nothing for one that did not come. */
export function badArrival(a: Arrival, goods: Bought): { qty?: true; paid?: true } {
  const came = (toBase(goods, a.qty, a.unit) ?? 0n) > 0n;
  const paid = typedCents(a.paid);
  if (came) return paid === null ? { paid: true } : {};
  // money with no goods, or an amount that is nothing: not left out in silence
  return (paid ?? 0) > 0 || (micro(a.qty) ?? 0n) > 0n ? { qty: true } : {};
}

const named = (some: readonly { qty: bigint; unit: BaseUnit; name: string }[]) =>
  some.map((x) => `${qtyText(x.qty, x.unit)} de ${x.name}`);

/** What changed of an order since it was read; null when nothing did. */
export function cameMeanwhile(was: PurchaseOrder, now: PurchaseOrder): string | null {
  if (now.status === 'cancelled') return T.pedidos.canceladoAhora;
  const moved = now.lines.map((l) => {
    const before = was.lines.find((x) => x.id === l.id);
    const qty = (micro(l.received_base) ?? 0n) - (micro(before?.received_base) ?? 0n);
    return { qty, unit: l.base_unit, name: l.ingredient_name };
  });
  const more = named(moved.filter((x) => x.qty > 0n));
  const less = named(moved.filter((x) => x.qty < 0n).map((x) => ({ ...x, qty: -x.qty })));
  const says = [
    ...(more.length > 0 ? [T.pedidos.llegoAhora(more)] : []),
    ...(less.length > 0 ? [T.pedidos.seQuitoAhora(less)] : []),
  ];
  return says.length === 0 ? null : says.join(' ');
}

/** What changed of what is on its way (`comingOf`), among what is being ordered. */
export function askedMeanwhile(
  was: ReadonlyMap<string, bigint>,
  now: ReadonlyMap<string, bigint>,
  items: readonly Item[],
): string | null {
  const moved = items.map(({ id, unit, name }) => ({
    qty: (now.get(id) ?? 0n) - (was.get(id) ?? 0n),
    unit,
    name,
  }));
  const more = named(moved.filter((x) => x.qty > 0n));
  const less = named(moved.filter((x) => x.qty < 0n).map((x) => ({ ...x, qty: -x.qty })));
  const says = [
    ...(more.length > 0 ? [T.pedir.sePidioAhora(more)] : []),
    ...(less.length > 0 ? [T.pedir.yaNoVieneAhora(less)] : []),
  ];
  return says.length === 0 ? null : says.join(' ');
}

/** What is still to come first; the rest stays the newest first. */
export const orderList = (all: readonly PurchaseOrder[]): PurchaseOrder[] =>
  [...all].sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending'));

/* "Compartido hoy" lives only on this device: whether the message was sent cannot be known. */
const sharedKey = (place: string, supplier: string | null | undefined) =>
  `tamal.order.shared.${place}.${supplier ?? 'none'}`;

export function sharedOn(place: string, supplier: string | null | undefined): string | null {
  try {
    return window.localStorage.getItem(sharedKey(place, supplier));
  } catch {
    return null;
  }
}

export function markShared(place: string, supplier: string | null | undefined, day: string): void {
  try {
    window.localStorage.setItem(sharedKey(place, supplier), day);
  } catch {
    // no storage: the mark only lasts while the screen is open
  }
}
